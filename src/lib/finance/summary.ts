// Single source of truth for finance math. `computeFinanceData` holds ALL the money
// rules (range totals, per-project breakdown, and the per-day maps the chart is built
// from). The Finances page consumes it for its overview + chart, and the Dashboard
// consumes it (via computeCompanyFinanceSummary) for its KPI cards, so the two can
// never disagree. The Finances page owns only presentation on top of this (bucketing
// days into bars, axis labels, drilldown), never the money rules.

import type { Project, ProjectInvoice, TimeEntry, TeamMember, EmployeeEarningsData, InvoiceLineItem } from '@/lib/types';
import { getWorkedHours, getWorkedHoursByDay } from '@/lib/time-entry-utils';
import { ensureLineItems, spreadLineItem } from '@/lib/invoice-utils';
import { dayVestingRatio } from '@/lib/finance/vesting';
import { invoiceAmountReceived, invoiceTaxRate } from '@/lib/invoice-payments';
import { billsHourly, projectBillingTotals, type ProjectBillingTotals } from '@/lib/project-billing';
import { activeRegion } from '@/lib/region';

export interface DateRange { startKey: string; endKey: string }

export interface FinanceEngineInput {
  projects: Project[];
  invoices: ProjectInvoice[];
  timeEntries: TimeEntry[];
  team: TeamMember[];
  rateByProject: Map<string, number>;
  now: number;
  timezone?: string;
  range: DateRange;
  selectedProjectIds?: Set<string>;
  /** Total revenue-split percent per invoice line (see lineShareKey). Empty for
   *  callers who cannot see compensation, which leaves every line at 100%. */
  lineSharePercent?: ReadonlyMap<string, number>;
  /** Retainer months covering today that have no invoice line yet. */
  accruingRetainerLines?: AccruingRetainerLine[];
  /** ISO 4217 the totals are in. Left out, the workspace currency. */
  currency?: string;
}

/**
 * Whether an invoice counts toward totals in `currency` (the workspace's
 * unless given). An invoice without a currency predates 1.7.0 and is in the
 * workspace currency. Totals never add one currency to another.
 */
export function invoiceInCurrency(currency?: string): (invoice: Pick<ProjectInvoice, 'currency'>) => boolean {
  const code = (currency || activeRegion().currency).toUpperCase();
  return (invoice) => (invoice.currency || code).toUpperCase() === code;
}

/** One row of the retainer_accruing_lines() RPC. */
export interface AccruingRetainerLine {
  project_id: string;
  retainer_id: string;
  period_start: string;
  period_end: string;
  amount: number;
  share_percent: number;
}

export const lineShareKey = (invoiceId: string, lineItemId: string) => `${invoiceId}:${lineItemId}`;

/** A fixed or recurring line that accrues revenue, with the part owed to split members. */
export interface ServiceAccrualLine {
  projectId: string;
  item: InvoiceLineItem;
  fallbackDate: string;
  /** 0..1 of the line that belongs to split members, not the company. */
  shareRatio: number;
}

/**
 * Every line that vests day by day: real fixed and recurring invoice lines,
 * plus a stand-in for a retainer month that has not been invoiced yet, so an
 * arrears retainer (or a late draft) still ticks during the month it covers.
 */
export function serviceAccrualLines(
  invoices: ProjectInvoice[],
  input: Pick<FinanceEngineInput, 'lineSharePercent' | 'accruingRetainerLines' | 'currency'>,
  projectIncluded: (projectId: string) => boolean = () => true,
): ServiceAccrualLine[] {
  const lines: ServiceAccrualLine[] = [];
  const ratio = (percent: number) => Math.min(1, Math.max(0, percent / 100));
  const inCurrency = invoiceInCurrency(input.currency);
  for (const invoice of invoices) {
    if (invoice.status === 'cancelled' || !projectIncluded(invoice.project_id) || !inCurrency(invoice)) continue;
    for (const item of ensureLineItems(invoice)) {
      if (item.item_type !== 'fixed' && item.item_type !== 'recurring') continue;
      lines.push({
        projectId: invoice.project_id,
        item,
        fallbackDate: invoice.date,
        // A discount (negative line) never carries a split: it comes out of the company's share.
        shareRatio: item.amount > 0 ? ratio(input.lineSharePercent?.get(lineShareKey(invoice.id, item.id)) ?? 0) : 0,
      });
    }
  }
  for (const accruing of input.accruingRetainerLines ?? []) {
    if (!projectIncluded(accruing.project_id)) continue;
    lines.push({
      projectId: accruing.project_id,
      item: {
        id: `accruing:${accruing.retainer_id}:${accruing.period_start}`,
        position: 0,
        item_type: 'recurring',
        amount: accruing.amount,
        description: '',
        service_start_date: accruing.period_start,
        service_end_date: accruing.period_end,
        recurrence_frequency: 'monthly',
        retainer_id: accruing.retainer_id,
      },
      fallbackDate: accruing.period_start,
      shareRatio: ratio(accruing.share_percent),
    });
  }
  return lines;
}

export interface ProjectFinanceRow {
  id: string;
  name: string;
  color?: string;
  hourlyRate: number | null;
  isHourly: boolean;
  invoiced: number;
  earned: number;
  received: number;
  /** Balances as of now, whatever the range (projectBillingTotals). */
  unpaid: number;
  overdue: number;
  notInvoiced: number;
  hours: number;
}

export interface DayProjectWork { hours: number; value: number; teamContribution: number }

export interface FinanceData {
  // Range totals
  earned: number;
  received: number;
  invoiced: number;
  hours: number;
  // Balances as of now, whatever the range: the sum of the projects' own.
  unpaid: number;
  overdue: number;
  notInvoiced: number;
  /** Client value of worked time still awaiting approval. Not in `earned`. */
  pendingEarned: number;
  activeInvoicesCount: number;
  /** Open or in-range invoices in another currency, left out of every total. */
  excludedInvoices: number;
  // Per-project rows (range-scoped earned/received/invoiced; balances as of now)
  projectBreakdown: ProjectFinanceRow[];
  /** Every invoice dated in the range, in any currency, for listing. */
  invoicesInRange: ProjectInvoice[];
  // Per-day maps the chart/drilldown are built from (presentation lives in the page)
  workByDay: Map<string, Map<string, DayProjectWork>>;
  fixedByDayProject: Map<string, Map<string, number>>;
  recurringByDayProject: Map<string, Map<string, number>>;
  paymentsByDay: Map<string, number>;
  projectLookup: Map<string, Project>;
}

/**
 * Agent sessions remain in real elapsed time until approval, when the database
 * replaces them with their multiplier-adjusted billed duration. Project the
 * same duration before approval so finance values do not jump during review.
 * Once converted, the stored segments already include the multiplier.
 */
export function projectedBillingMultiplier(entry: TimeEntry): number {
  if (entry.billing_converted_at) return 1;
  const multiplier = Number(entry.billing_multiplier);
  return Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
}

/** Mirror the database's approval-time agent conversion without mutating data. */
export function projectTimeEntryForBilling(entry: TimeEntry, now: number): TimeEntry {
  const multiplier = projectedBillingMultiplier(entry);
  if (multiplier === 1) return entry;

  const startMs = Date.parse(entry.start_time);
  if (!Number.isFinite(startMs)) return entry;
  const billedEnd = new Date(startMs + (getWorkedHours(entry, now) * multiplier * 3_600_000)).toISOString();
  return {
    ...entry,
    end_time: billedEnd,
    segments: [{ start: entry.start_time, end: billedEnd }],
  };
}

/** What decides whether a project's hours are worth money, and how much. */
export type BillableProject = Pick<Project, 'id' | 'hourly_rate' | 'bills_client' | 'client_time_billing' | 'fixed_price' | 'is_home'>;

/**
 * What an hour of client time is worth: the rate it was logged at, whatever
 * its project bills by now, so changing how a project bills never rewrites
 * what past hours earned. An entry with no rate follows its project, and is
 * worth nothing unless that bills its hours.
 */
export function clientHourRate(
  entry: Pick<TimeEntry, 'hourly_rate' | 'project_id'>,
  project: BillableProject | undefined,
  rateByProject?: ReadonlyMap<string, number>,
): number {
  if (entry.hourly_rate != null) return entry.hourly_rate;
  if (project && !billsHourly(project)) return 0;
  return rateByProject?.get(entry.project_id) ?? project?.hourly_rate ?? 0;
}

export interface CompanyBalances {
  byProject: Map<string, ProjectBillingTotals>;
  unpaid: number;
  overdue: number;
  notInvoiced: number;
  received: number;
}

/** Every project's balances in one currency, and their sum. */
export function companyBalances(
  projects: Project[],
  invoices: ProjectInvoice[],
  timeEntries: TimeEntry[],
  currency: string = activeRegion().currency,
): CompanyBalances {
  const group = <T extends { project_id: string }>(rows: T[]) => {
    const byProject = new Map<string, T[]>();
    for (const row of rows) {
      const list = byProject.get(row.project_id);
      if (list) list.push(row);
      else byProject.set(row.project_id, [row]);
    }
    return byProject;
  };
  const invoicesOf = group(invoices);
  const entriesOf = group(timeEntries);
  const byProject = new Map(projects.map(project => [
    project.id,
    projectBillingTotals(project, invoicesOf.get(project.id) ?? [], entriesOf.get(project.id) ?? [], currency),
  ]));
  const sum = (key: 'unpaid' | 'overdue' | 'notInvoiced' | 'received') =>
    [...byProject.values()].reduce((total, row) => total + Math.round(row[key] * 100), 0) / 100;
  return { byProject, unpaid: sum('unpaid'), overdue: sum('overdue'), notInvoiced: sum('notInvoiced'), received: sum('received') };
}

/**
 * The finance engine. Computes every money figure the app shows from raw workspace
 * data for a given range + project filter. Pure and side-effect free.
 */
export function computeFinanceData(input: FinanceEngineInput): FinanceData {
  const { projects, invoices, timeEntries, team, rateByProject, now, timezone, range } = input;
  const { startKey, endKey } = range;
  const sel = input.selectedProjectIds;
  const filterActive = !!sel && sel.size > 0;
  const fProjects = filterActive ? projects.filter(p => sel!.has(p.id)) : projects;
  const projectInvoices = filterActive ? invoices.filter(i => sel!.has(i.project_id)) : invoices;
  const fTimeEntries = filterActive ? timeEntries.filter(t => sel!.has(t.project_id)) : timeEntries;

  // Totals add only invoices in the workspace currency; the rest are counted
  // so the page can say what it left out.
  const inCurrency = invoiceInCurrency(input.currency);
  const fInvoices = projectInvoices.filter(inCurrency);
  const isInRange = (inv: ProjectInvoice) => inv.date >= startKey && inv.date <= endKey;
  const excludedInvoices = projectInvoices.filter(inv =>
    !inCurrency(inv) && inv.status !== 'cancelled' && (isInRange(inv) || inv.status !== 'paid'),
  ).length;

  // ── Range-aware invoice / payment filters ──
  const invoicesInRange = projectInvoices.filter(isInRange);
  const activeInvoices = fInvoices.filter(inv => isInRange(inv) && inv.status !== 'cancelled');
  // Money received, by the day each payment arrived: a paid invoice counts its
  // whole amount, a part payment its share (lib/invoice-payments.ts).
  const taxRateByProject = new Map(projects.map(p => [p.id, p.tax_rate ?? null]));
  const paymentsInRange = fInvoices
    .filter(inv => inv.status !== 'cancelled')
    .flatMap(inv => invoiceAmountReceived(inv, invoiceTaxRate(inv, taxRateByProject.get(inv.project_id)))
      .map(part => ({ project_id: inv.project_id, date: part.date, amount: part.amount })))
    .filter(part => part.date >= startKey && part.date <= endKey);
  const invoiced = activeInvoices.reduce((s, i) => s + i.amount, 0);
  const received = paymentsInRange.reduce((s, part) => s + part.amount, 0);
  // A count is not money: every currency counts.
  const activeInvoicesCount = projectInvoices.filter(inv => isInRange(inv) && inv.status !== 'cancelled').length;

  // ── Hours fragmented by calendar day (chart, totals, per-project rows) ──
  const workByDay = new Map<string, Map<string, DayProjectWork>>();
  const hoursByProjectInRange = new Map<string, number>();
  const hourlyEarnedByProjectInRange = new Map<string, number>();
  const teamContributionByProjectInRange = new Map<string, number>();
  const payableMemberIds = new Set(
    team.filter(member => member.role !== 'owner' && member.role !== 'agent').map(member => member.id),
  );
  // The owner's own time answers to nobody, so it is revenue the moment it is
  // worked and a running timer ticks up live. Everyone else's time is a request
  // that the owner approves, and a request is not revenue yet.
  const ownerMemberIds = new Set(
    team.filter(member => member.role === 'owner').map(member => member.id),
  );
  const projectLookup = new Map(fProjects.map(p => [p.id, p]));
  let hours = 0;
  let hourlyEarnedInRange = 0;
  let teamContributionInRange = 0;
  let pendingEarnedInRange = 0;

  for (const te of fTimeEntries) {
    const rate = clientHourRate(te, projectLookup.get(te.project_id), rateByProject);
    const billingEntry = projectTimeEntryForBilling(te, now);
    for (const [dayKey, workedHours] of getWorkedHoursByDay(billingEntry, now)) {
      if (dayKey < startKey || dayKey > endKey) continue;
      const billableValue = te.work_type === 'internal' ? 0 : workedHours * rate;
      const isEmployee = payableMemberIds.has(te.member_id);
      // Time that needs approving is not revenue until it is approved, and
      // time that needs no approving is revenue as it is worked. Gating the
      // owner's own hours too would have meant a live timer reporting nothing
      // earned all day; gating nobody's meant an agent's disputed session was
      // already counted, so rejecting part of it made the books fall.
      const needsApproval = !ownerMemberIds.has(te.member_id);
      const counts = !needsApproval || te.approval_status === 'approved';
      const isApprovedEmployeeWork = isEmployee && te.approval_status === 'approved';
      const value = isEmployee || !counts ? 0 : billableValue;
      if (!isEmployee && !counts) pendingEarnedInRange += billableValue;
      const teamContribution = isApprovedEmployeeWork
        ? billableValue - (workedHours * Number(te.compensation_rate || 0))
        : 0;
      hours += workedHours;
      hourlyEarnedInRange += value;
      teamContributionInRange += teamContribution;
      hoursByProjectInRange.set(te.project_id, (hoursByProjectInRange.get(te.project_id) ?? 0) + workedHours);
      hourlyEarnedByProjectInRange.set(te.project_id, (hourlyEarnedByProjectInRange.get(te.project_id) ?? 0) + value);
      teamContributionByProjectInRange.set(te.project_id, (teamContributionByProjectInRange.get(te.project_id) ?? 0) + teamContribution);
      let dayMap = workByDay.get(dayKey);
      if (!dayMap) { dayMap = new Map(); workByDay.set(dayKey, dayMap); }
      const cur = dayMap.get(te.project_id) ?? { hours: 0, value: 0, teamContribution: 0 };
      cur.hours += workedHours;
      cur.value += value;
      cur.teamContribution += teamContribution;
      dayMap.set(te.project_id, cur);
    }
  }

  // Payments received per day (range-scoped), for the chart.
  const paymentsByDay = new Map<string, number>();
  for (const part of paymentsInRange) {
    paymentsByDay.set(part.date, (paymentsByDay.get(part.date) ?? 0) + part.amount);
  }

  // Amortized fixed/recurring revenue per day, broken down by project, vested to `now`.
  const fixedByDayProject = new Map<string, Map<string, number>>();
  const recurringByDayProject = new Map<string, Map<string, number>>();
  // A split line counts for the company's part only, the same way employee
  // hours count for their margin (teamContribution) and not their full value.
  for (const line of serviceAccrualLines(fInvoices, input, pid => !filterActive || sel!.has(pid))) {
    const bucket = line.item.item_type === 'recurring' ? recurringByDayProject : fixedByDayProject;
    for (const [dk, dollars] of spreadLineItem(line.item, line.fallbackDate)) {
      if (dk < startKey || dk > endKey) continue;
      const vested = dollars * (1 - line.shareRatio) * dayVestingRatio(dk, now, timezone);
      // A negative amount is a discount coming off the company's share, so only zero is skipped.
      if (vested === 0) continue;
      if (!bucket.has(dk)) bucket.set(dk, new Map());
      const pmap = bucket.get(dk)!;
      pmap.set(line.projectId, (pmap.get(line.projectId) ?? 0) + vested);
    }
  }

  const accruedByProjectInRange = new Map<string, number>();
  let totalAccruedInRange = 0;
  for (const bucket of [fixedByDayProject, recurringByDayProject]) {
    for (const [, pmap] of bucket) {
      for (const [pid, dollars] of pmap) {
        accruedByProjectInRange.set(pid, (accruedByProjectInRange.get(pid) ?? 0) + dollars);
        totalAccruedInRange += dollars;
      }
    }
  }

  const earned = hourlyEarnedInRange + totalAccruedInRange + teamContributionInRange;

  // An archived project can still be owed money, so every project counts here.
  const balances = companyBalances(fProjects, projectInvoices, fTimeEntries, input.currency);

  const projectBreakdown: ProjectFinanceRow[] = fProjects
    .map(p => {
      const pInvoices = activeInvoices.filter(inv => inv.project_id === p.id);
      const pPayments = paymentsInRange.filter(inv => inv.project_id === p.id);
      const pHours = hoursByProjectInRange.get(p.id) ?? 0;
      const pHourlyEarned = hourlyEarnedByProjectInRange.get(p.id) ?? 0;
      const pTeamContribution = teamContributionByProjectInRange.get(p.id) ?? 0;
      const pAccrued = accruedByProjectInRange.get(p.id) ?? 0;
      const balance = balances.byProject.get(p.id);
      return {
        id: p.id,
        name: p.name,
        color: p.color,
        hourlyRate: p.hourly_rate,
        isHourly: billsHourly(p),
        invoiced: pInvoices.reduce((s, i) => s + i.amount, 0),
        earned: pHourlyEarned + pAccrued + pTeamContribution,
        received: pPayments.reduce((s, part) => s + part.amount, 0),
        unpaid: balance?.unpaid ?? 0,
        overdue: balance?.overdue ?? 0,
        notInvoiced: balance?.notInvoiced ?? 0,
        hours: pHours,
      };
    })
    .filter(p => p.invoiced !== 0 || p.received !== 0 || p.hours > 0 || p.unpaid > 0 || p.notInvoiced !== 0 || Math.abs(p.earned) > 0.005)
    .sort((a, b) => b.earned - a.earned);

  return {
    earned, received, invoiced, hours,
    unpaid: balances.unpaid, overdue: balances.overdue, notInvoiced: balances.notInvoiced,
    pendingEarned: pendingEarnedInRange, activeInvoicesCount, excludedInvoices,
    projectBreakdown, invoicesInRange,
    workByDay, fixedByDayProject, recurringByDayProject, paymentsByDay, projectLookup,
  };
}

// ── Company summary (dashboard KPI cards) — thin view over the engine ──
export interface CompanyFinanceSummary {
  earned: number; received: number; invoiced: number; hours: number;
  unpaid: number; overdue: number; notInvoiced: number;
  /** Invoices in another currency, left out of these totals (see excludedNote). */
  excludedInvoices: number;
}

export function computeCompanyFinanceSummary(input: FinanceEngineInput): CompanyFinanceSummary {
  const d = computeFinanceData(input);
  return {
    earned: d.earned, received: d.received, invoiced: d.invoiced, hours: d.hours,
    unpaid: d.unpaid, overdue: d.overdue, notInvoiced: d.notInvoiced, excludedInvoices: d.excludedInvoices,
  };
}

// Contributor attribution is additive to the established finance engine.
// It does not redefine `earned`, so Dashboard and Finances totals retain their
// existing contract while the new UI can explain who produced the value.
export type FinanceAttributionSource = 'owner' | 'human' | 'agent' | 'business';
export type FinanceCostTracking = 'tracked' | 'not_tracked';

export interface FinanceAttributionRow {
  id: string;
  name: string;
  source: FinanceAttributionSource;
  memberId: string | null;
  grossRevenue: number;
  recordedCost: number | null;
  contribution: number | null;
  hours: number;
  costTracking: FinanceCostTracking;
}

export interface FinanceAttributionData {
  rows: FinanceAttributionRow[];
  grossRevenue: number;
  recordedCost: number | null;
  contribution: number | null;
  hours: number;
  costTracking: FinanceCostTracking;
}

export interface FinanceAttributionInput extends FinanceEngineInput {
  /** A present key, including a zero value, means usage cost is tracked. */
  agentUsageCostByMember?: ReadonlyMap<string, number>;
  selectedMemberIds?: Set<string>;
  selectedSources?: Set<FinanceAttributionSource>;
}

export function computeFinanceAttribution(input: FinanceAttributionInput): FinanceAttributionData {
  const { startKey, endKey } = input.range;
  const selectedProjects = input.selectedProjectIds;
  const projectIncluded = (projectId: string) => !selectedProjects?.size || selectedProjects.has(projectId);
  const memberIncluded = (memberId: string | null) => !input.selectedMemberIds?.size || (!!memberId && input.selectedMemberIds.has(memberId));
  const sourceIncluded = (source: FinanceAttributionSource) => !input.selectedSources?.size || input.selectedSources.has(source);
  const projectLookup = new Map(input.projects.map(project => [project.id, project]));
  const memberLookup = new Map(input.team.map(member => [member.id, member]));
  const mutableRows = new Map<string, FinanceAttributionRow>();

  const ensureMemberRow = (member: TeamMember): FinanceAttributionRow | null => {
    const source: FinanceAttributionSource = member.role === 'owner'
      ? 'owner'
      : member.role === 'agent'
        ? 'agent'
        : 'human';
    if (!memberIncluded(member.id) || !sourceIncluded(source)) return null;
    let row = mutableRows.get(member.id);
    if (!row) {
      const agentCostTracked = source !== 'agent' || input.agentUsageCostByMember?.has(member.id) === true;
      const cost = source === 'agent'
        ? (agentCostTracked ? Number(input.agentUsageCostByMember?.get(member.id) ?? 0) : null)
        : 0;
      row = {
        id: member.id,
        name: member.name,
        source,
        memberId: member.id,
        grossRevenue: 0,
        recordedCost: cost,
        contribution: cost === null ? null : -cost,
        hours: 0,
        costTracking: agentCostTracked ? 'tracked' : 'not_tracked',
      };
      mutableRows.set(member.id, row);
    }
    return row;
  };

  // Usage cost can exist in a range with no billable entry, such as an audit
  // or an idle scheduled check. Preserve that cost as a zero-revenue row.
  if (input.agentUsageCostByMember) {
    for (const member of input.team) {
      if (member.role === 'agent' && input.agentUsageCostByMember.has(member.id)) ensureMemberRow(member);
    }
  }

  for (const entry of input.timeEntries) {
    if (!projectIncluded(entry.project_id) || entry.work_type === 'internal') continue;
    const member = memberLookup.get(entry.member_id);
    if (!member) continue;
    // Same rule as computeFinanceData: whoever needs approving waits for it,
    // and the owner, who approves, does not wait for themselves.
    if (member.role !== 'owner' && entry.approval_status !== 'approved') continue;
    const row = ensureMemberRow(member);
    if (!row) continue;
    const project = projectLookup.get(entry.project_id);
    const rate = clientHourRate(entry, project, input.rateByProject);
    const billingEntry = projectTimeEntryForBilling(entry, input.now);
    for (const [dateKey, workedHours] of getWorkedHoursByDay(billingEntry, input.now)) {
      if (dateKey < startKey || dateKey > endKey) continue;
      const revenue = workedHours * rate;
      const compensation = row.source === 'human'
        ? workedHours * Number(entry.compensation_rate || 0)
        : 0;
      row.hours += workedHours;
      row.grossRevenue += revenue;
      if (row.recordedCost !== null) row.recordedCost += compensation;
      if (row.contribution !== null) row.contribution += revenue - compensation;
    }
  }

  if (sourceIncluded('business') && !input.selectedMemberIds?.size) {
    let businessRevenue = 0;
    // What split members earn out of this revenue: cost of revenue, not margin.
    let businessShareCost = 0;
    for (const line of serviceAccrualLines(input.invoices, input, projectIncluded)) {
      for (const [dateKey, dollars] of spreadLineItem(line.item, line.fallbackDate)) {
        if (dateKey < startKey || dateKey > endKey) continue;
        const vested = dollars * dayVestingRatio(dateKey, input.now, input.timezone);
        businessRevenue += vested;
        businessShareCost += vested * line.shareRatio;
      }
    }
    mutableRows.set('business', {
      id: 'business',
      name: 'Business revenue',
      source: 'business',
      memberId: null,
      grossRevenue: businessRevenue,
      recordedCost: businessShareCost,
      contribution: businessRevenue - businessShareCost,
      hours: 0,
      costTracking: 'tracked',
    });
  }

  const rows = Array.from(mutableRows.values())
    .filter(row => row.grossRevenue !== 0 || row.recordedCost !== 0 || row.hours !== 0 || row.source === 'business')
    .sort((a, b) => b.grossRevenue - a.grossRevenue || a.name.localeCompare(b.name));
  const hasUntrackedCost = rows.some(row => row.costTracking === 'not_tracked');
  const grossRevenue = rows.reduce((sum, row) => sum + row.grossRevenue, 0);
  const recordedCost = hasUntrackedCost ? null : rows.reduce((sum, row) => sum + Number(row.recordedCost), 0);
  const contribution = hasUntrackedCost ? null : rows.reduce((sum, row) => sum + Number(row.contribution), 0);

  return {
    rows,
    grossRevenue,
    recordedCost,
    contribution,
    hours: rows.reduce((sum, row) => sum + row.hours, 0),
    costTracking: hasUntrackedCost ? 'not_tracked' : 'tracked',
  };
}

// ── Member earnings summary (earnings.own.read) ──
export interface MemberEarningsSummary { earned: number; owed: number }

export function computeMemberEarningsSummary(data: EmployeeEarningsData, range: DateRange): MemberEarningsSummary {
  const { startKey, endKey } = range;
  let earned = 0;
  for (const entry of data.entries) {
    if (entry.approval_status !== 'approved') continue;
    const rate = Number(entry.compensation_rate || 0);
    for (const [dateKey, workedHours] of getWorkedHoursByDay(entry)) {
      if (dateKey < startKey || dateKey > endKey) continue;
      earned += workedHours * rate;
    }
  }
  for (const adjustment of data.adjustments) {
    if (adjustment.voided_at || adjustment.effective_date < startKey || adjustment.effective_date > endKey) continue;
    earned += Number(adjustment.amount) * (adjustment.adjustment_type === 'deduction' ? -1 : 1);
  }
  // Revenue-split earnings land on the day the client paid. A reversed one
  // still counts; its clawback is the deduction written alongside it.
  const shareEarnings = (data.shareEarnings ?? []).filter(item => !item.voided_at);
  for (const earning of shareEarnings) {
    if (earning.earned_date < startKey || earning.earned_date > endKey) continue;
    earned += Number(earning.amount);
  }
  const allApproved = data.entries
    .filter(entry => entry.approval_status === 'approved')
    .reduce((sum, entry) => sum + [...getWorkedHoursByDay(entry).values()].reduce((s, v) => s + v, 0) * Number(entry.compensation_rate || 0), 0)
    + data.adjustments
      .filter(item => !item.voided_at)
      .reduce((sum, item) => sum + Number(item.amount) * (item.adjustment_type === 'deduction' ? -1 : 1), 0)
    + shareEarnings.reduce((sum, item) => sum + Number(item.amount), 0);
  const allocated = data.allocations.reduce((sum, allocation) => sum + Number(allocation.allocated_amount), 0);
  return { earned, owed: Math.max(0, allApproved - allocated) };
}
