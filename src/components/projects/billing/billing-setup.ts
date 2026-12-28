import { hasPermission, isModuleEnabled, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { invoiceInCurrency } from '@/lib/finance/summary';
import { formatMoney, formatMoneyExact } from '@/lib/format';
import { billsClient, billsHourly, fixedPriceLeft } from '@/lib/project-billing';
import { BUDGET_MAX, budgetNumber, type ProjectBasics } from '@/lib/project-form';
import { appLocale } from '@/lib/region';
import type { BillingForecastItem, Project, ProjectBillingPlan, ProjectBillingRun, ProjectHourlyRate, ProjectInvoice, ProjectRetainer } from '@/lib/types';
import type { ProjectRetainerBundle } from '@/lib/supabase/queries';

/**
 * What the Billing card says and what the Billing window sends, on their own.
 * A project's billing spans its row, its client rate schedule, its billing
 * plan and its retainers; a save touches only the parts that changed. Pure.
 */

// ── Who may do what ───────────────────────────────────────────────────

export interface BillingRights {
  /** The project row: billed or not, tracked hours, fixed price, bill to, tax, time tracking, budget. */
  project: boolean;
  /** The client rate and its schedule. */
  rate: boolean;
  /** When drafts are made and the payment terms. */
  plan: boolean;
  /** Retainers. */
  fees: boolean;
  /** Revenue splits on retainers. */
  splits: boolean;
  /** The plan, its runs and the forecast can be read. */
  read: boolean;
  readFees: boolean;
  /** The client rate can be seen (without it the server sends none). */
  seeRate: boolean;
  /** Bill to, email and tax can be seen. */
  seeDetails: boolean;
  timeOn: boolean;
}

export function billingRights(access: AccessContext | null | undefined): BillingRights {
  const can = (key: PermissionKey) => hasPermission(access, key);
  const fees = can('invoices.manage');
  const read = can('invoices.read');
  return {
    project: can('projects.manage') && can('billing.manage'),
    rate: can('billing.manage'),
    // The plan is readable only with invoices.read: never edit what cannot be seen.
    plan: fees && read,
    fees,
    splits: fees && can('compensation.manage'),
    read,
    readFees: read || fees,
    seeRate: can('billing.manage') || can('finance.company.read'),
    seeDetails: can('billing.manage'),
    timeOn: isModuleEnabled(access, 'time'),
  };
}

/** The Edit button shows for anyone who can change some of it; an unbilled project needs someone who can turn it on. */
export function mayEditBilling(rights: BillingRights, billed: boolean): boolean {
  return rights.project || rights.fees || (billed && rights.rate);
}

/**
 * Whether time tracking and the budget are set in the Billing window. For
 * whoever cannot change them there (the home project never bills, Billing is
 * off, no billing rights) the project's Settings keep what they may change.
 */
export function setsTimeInBilling(rights: BillingRights, project: Pick<Project, 'is_home'>): boolean {
  return rights.project && rights.readFees && !project.is_home;
}

export const tracksTime = (project: Pick<Project, 'time_tracking_enabled' | 'hourly_tracking'>): boolean =>
  project.time_tracking_enabled ?? project.hourly_tracking ?? false;

// ── Words ─────────────────────────────────────────────────────────────

/** "$150" or "$150.50": cents only when there are some. */
export function plainMoney(value: number, currency?: string | null): string {
  return value % 1 === 0 ? formatMoney(value, { currency }) : formatMoneyExact(value, { currency });
}

export function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

function listJoin(parts: string[]): string {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function shortDay(date: string): string {
  return new Date(`${date.slice(0, 10)}T12:00:00`).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' });
}

/** When tracked hours go on a draft, after "$150/hr, ". */
export function hoursWhen(plan: ProjectBillingPlan, today: string): string {
  if (plan.hours_trigger === 'manual') return 'added to invoices by hand';
  if (plan.paused) return 'drafts paused';
  if (plan.ends_on && plan.ends_on < today) return `drafts stopped ${shortDay(plan.ends_on)}`;
  const amount = plan.trigger_amount ? plainMoney(plan.trigger_amount, plan.currency) : 'a set amount';
  switch (plan.hours_trigger) {
    case 'days_of_month':
      return `drafted on the ${listJoin(plan.days_of_month.map((day) => (day === 31 ? 'last day' : ordinal(day))))}`;
    case 'every_weeks':
      return plan.every_weeks === 1 ? 'drafted every week' : `drafted every ${plan.every_weeks} weeks`;
    case 'reaches_amount':
      return `drafted when they reach ${amount}`;
    case 'fixed_blocks':
      return `drafted in blocks of ${amount}`;
  }
}

export function termsText(days: number): string {
  return days === 0 ? 'Due on receipt' : `Due in ${days} ${days === 1 ? 'day' : 'days'}`;
}

// ── Reading what is set ───────────────────────────────────────────────

/** The client rate in force: the schedule's, else the project's own. */
export function currentRate(project: Pick<Project, 'hourly_rate'>, rates: ProjectHourlyRate[] | undefined, now = Date.now()): number | null {
  const active = (rates ?? [])
    .filter((rate) => new Date(rate.effective_at).getTime() <= now)
    .sort((a, b) => b.effective_at.localeCompare(a.effective_at))[0];
  return active ? Number(active.hourly_rate) : project.hourly_rate ?? null;
}

/** The next rate already scheduled, if any. */
export function nextRate(rates: ProjectHourlyRate[] | undefined, now = Date.now()): ProjectHourlyRate | undefined {
  return (rates ?? [])
    .filter((rate) => new Date(rate.effective_at).getTime() > now)
    .sort((a, b) => a.effective_at.localeCompare(b.effective_at))[0];
}

/** When a rate set now starts: today from midnight, so all of today counts, unless a rate already started today (or that is unknown). */
export function rateStart(rates: ProjectHourlyRate[] | undefined, midnight: string, now = new Date()): string {
  const from = new Date(midnight).getTime();
  const taken = !rates || rates.some((rate) => {
    const at = new Date(rate.effective_at).getTime();
    return at >= from && at <= now.getTime();
  });
  return taken ? now.toISOString() : midnight;
}

/** Retainers that have not ended. */
export function liveFees(bundle: ProjectRetainerBundle | undefined, today: string): ProjectRetainer[] {
  return (bundle?.retainers ?? []).filter((fee) => !fee.end_date || fee.end_date >= today);
}

export function activeFees(bundle: ProjectRetainerBundle | undefined, today: string): ProjectRetainer[] {
  return liveFees(bundle, today).filter((fee) => fee.status === 'active');
}

function feeAmount(bundle: ProjectRetainerBundle, id: string, today: string): number {
  const history = bundle.amounts.filter((row) => row.retainer_id === id).sort((a, b) => a.effective_date.localeCompare(b.effective_date));
  return (history.filter((row) => row.effective_date <= today).at(-1) ?? history[0])?.amount ?? 0;
}

/** The next draft holding this fee. A prorated month carries a suffix on its label. */
function nextFeeDate(forecast: BillingForecastItem[] | undefined, name: string, today: string): string | null {
  return (forecast ?? []).filter((item) => item.status === 'upcoming' && item.date >= today
    && item.lines.some((line) => line.kind === 'retainer' && (line.label === name || line.label === `${name} (prorated)`)))
    .map((item) => item.date).sort()[0] ?? null;
}

/** What of a fixed price is on invoices so far, in the workspace currency. */
export function fixedProgress(project: Project, price: number, invoices: ProjectInvoice[], currency: string) {
  const left = fixedPriceLeft({ ...project, bills_client: true, fixed_price: price }, invoices.filter(invoiceInCurrency(currency)));
  return { left, invoiced: Math.round((price - left) * 100) / 100 };
}

// ── The card ──────────────────────────────────────────────────────────

export interface BillingFacts {
  project: Project;
  rights: Pick<BillingRights, 'seeRate' | 'seeDetails' | 'timeOn'>;
  today: string;
  currency: string;
  /** Left out while it loads, failed or may not be read: the card then says less, never something wrong. */
  rates?: ProjectHourlyRate[];
  plan?: ProjectBillingPlan;
  fees?: ProjectRetainerBundle;
  forecast?: BillingForecastItem[];
  runs?: ProjectBillingRun[];
  invoices?: ProjectInvoice[];
  /** The primary client's email. */
  clientEmail?: string | null;
  /** False when the project has no primary client: an invoice email needs one. */
  hasClient?: boolean;
}

export interface BillingLine { key: string; label: string; text: string }

export interface BillingSummary {
  billed: boolean;
  lines: BillingLine[];
  /** Only what stops billing. */
  warnings: string[];
}

export function billingSummary(facts: BillingFacts): BillingSummary {
  const { project, rights, today, plan, fees } = facts;
  if (!billsClient(project)) return { billed: false, lines: [], warnings: [] };
  const lines: BillingLine[] = [];
  const warnings: string[] = [];

  const closed = project.status === 'completed' || project.status === 'archived';
  if (closed) warnings.push(`This project is ${project.status}, so nothing is drafted.`);

  const hours = billsHourly(project);
  if (hours) {
    const rate = currentRate(project, facts.rates);
    const parts = [
      !rights.seeRate ? 'Billed by tracked time' : rate ? `${plainMoney(rate)}/hr` : 'No client rate yet',
      plan && hoursWhen(plan, today),
    ].filter(Boolean);
    lines.push({ key: 'hours', label: 'Hours', text: parts.join(', ') });
    if (rights.seeRate && !rate) warnings.push('No client rate is set, so tracked hours cannot be billed.');
    if (!rights.timeOn || !tracksTime(project)) {
      warnings.push('Time tracking is off, so there are no hours to bill.');
    }
    if (plan && plan.hours_trigger !== 'manual') {
      if (plan.paused) warnings.push('Drafts of tracked hours are paused. Hours keep adding up.');
      const last = facts.runs?.[0];
      if (last?.outcome === 'failed' && !plan.paused) warnings.push(`The last draft of hours failed on ${shortDay(last.run_date)}. It is tried again every hour.`);
    }
  } else if (!rights.seeRate && project.client_time_billing === undefined) {
    // The server withheld it: say so rather than imply hours are not billed.
    lines.push({ key: 'hidden', label: 'Hours', text: 'Shown to people who manage billing' });
  }

  const current = liveFees(fees, today);
  for (const fee of current) {
    const amount = plainMoney(feeAmount(fees!, fee.id, today), fee.currency);
    const next = closed ? null : nextFeeDate(facts.forecast, fee.name, today);
    lines.push({
      key: fee.id,
      label: current.length > 1 ? fee.name : 'Monthly fee',
      text: fee.status === 'paused' ? `${amount}, paused` : `${amount} ${fee.billing_timing === 'arrears' ? 'after each month' : 'on the 1st'}${next ? `, next ${shortDay(next)}` : ''}`,
    });
  }

  if (project.fixed_price != null) {
    const price = plainMoney(project.fixed_price);
    const left = facts.invoices && fixedProgress(project, project.fixed_price, facts.invoices, facts.currency).left;
    lines.push({
      key: 'fixed',
      label: 'Fixed price',
      text: left === undefined ? price : left > 0 ? `${price}, ${plainMoney(left)} left to invoice` : `${price}, all invoiced`,
    });
  }

  if (lines.length === 0 && fees) lines.push({ key: 'manual', label: 'Invoices', text: 'Made by hand' });
  if (plan) lines.push({ key: 'terms', label: 'Payment', text: termsText(plan.payment_terms_days) });
  if (rights.seeDetails && facts.hasClient === false) {
    warnings.push('No primary client yet. Add one in project settings to email invoices.');
  } else if (rights.seeDetails && !project.billing_email?.trim() && !facts.clientEmail?.trim()) {
    warnings.push('No email to send invoices to. Add one here, or give the primary client one.');
  }
  return { billed: true, lines, warnings };
}

// ── The window ────────────────────────────────────────────────────────

/** The window's own fields. Retainers save in their own editor. */
export interface BillingDraft {
  bills: boolean;
  hours: boolean;
  rate: number | '';
  /** What new time starts as. */
  workType: 'client' | 'internal';
  /** Off pauses every active retainer. */
  fees: boolean;
  fixed: boolean;
  fixedPrice: number | '';
  address: string;
  email: string;
  taxRate: number | '';
  /** People log time here, billed or not. */
  track: boolean;
  budgetType: ProjectBasics['budgetType'];
  budgetValue: string;
}

export type PlanDraft = Omit<ProjectBillingPlan, 'project_id' | 'currency'>;

export function billingDraftOf(project: Project, rate: number | null, feesOn: boolean): BillingDraft {
  return {
    bills: billsClient(project),
    // As stored, also while billing is off: turning it back on brings hours back.
    hours: project.client_time_billing === 'hourly',
    rate: rate || '',
    workType: project.default_work_type ?? 'client',
    fees: feesOn,
    fixed: project.fixed_price != null,
    fixedPrice: project.fixed_price ?? '',
    address: project.billing_address ?? '',
    email: project.billing_email ?? '',
    taxRate: project.tax_rate ?? '',
    track: tracksTime(project),
    budgetType: project.budget_type ?? '',
    budgetValue: project.budget_value != null ? String(project.budget_value) : '',
  };
}

/** Hours start being billed with this save: switched on here, or billing came back with them on. */
const hoursStart = (base: BillingDraft, draft: BillingDraft) => draft.bills && draft.hours && !(base.bills && base.hours);

/** Billing the hours already means tracking them, so there is nothing left to choose. */
export const trackingImplied = (base: BillingDraft, draft: BillingDraft): boolean =>
  draft.bills && draft.hours && (base.track || hoursStart(base, draft));

export const budgetChanged = (base: BillingDraft, draft: BillingDraft): boolean =>
  draft.budgetType !== base.budgetType || (draft.budgetType !== '' && draft.budgetValue !== base.budgetValue);

/** Time tracking and the budget, which a project has whether or not it is billed. */
function timeAndBudget({ base, draft, rights }: BillingState): Partial<Project> {
  const row: Partial<Project> = {};
  const track = draft.track || trackingImplied(base, draft);
  if (rights.timeOn && track !== base.track) Object.assign(row, { time_tracking_enabled: track, hourly_tracking: track });
  if (budgetChanged(base, draft)) {
    row.budget_type = draft.budgetType || null;
    row.budget_value = draft.budgetType ? budgetNumber(draft.budgetValue) : null;
  }
  return row;
}

export function planProblem(plan: PlanDraft, today: string): string | null {
  const amountTrigger = plan.hours_trigger === 'reaches_amount' || plan.hours_trigger === 'fixed_blocks';
  if (plan.hours_trigger === 'manual') return null;
  if (plan.hours_trigger === 'days_of_month' && plan.days_of_month.length === 0) return 'Pick at least one day.';
  if (plan.hours_trigger === 'every_weeks' && !plan.weeks_anchor) return 'Pick the date of the first draft.';
  if (amountTrigger && !(plan.trigger_amount && plan.trigger_amount > 0)) return 'Enter the amount.';
  if (plan.cap_mode !== 'none' && plan.hours_trigger !== 'fixed_blocks' && !(plan.cap_value && plan.cap_value > 0)) return 'Enter the limit, or choose All unbilled hours.';
  if (plan.cap_mode === 'amount' && (plan.hours_trigger === 'days_of_month' || plan.hours_trigger === 'every_weeks') && Number(plan.cap_value) < plan.min_amount) {
    return 'The limit is under the smallest draft, so nothing would be drafted.';
  }
  if (plan.ends_on && plan.ends_on < today) return 'The stop date has already passed.';
  return null;
}

export interface BillingState {
  project: Project;
  base: BillingDraft;
  draft: BillingDraft;
  /** Null until it loads (or when it may not be read): then none of it is saved. */
  plan: ProjectBillingPlan | null;
  planEdits: Partial<PlanDraft>;
  /** Null until the retainers load. */
  activeFeeIds: string[] | null;
  rights: BillingRights;
  today: string;
}

export type BillingErrors = Partial<Record<'rate' | 'plan' | 'fees' | 'fixedPrice' | 'email' | 'taxRate' | 'budget', string>>;

export function billingErrors({ base, draft, plan, planEdits, activeFeeIds, rights, today }: BillingState): BillingErrors {
  const errors: BillingErrors = {};
  if (draft.budgetType && budgetChanged(base, draft)) {
    const budget = budgetNumber(draft.budgetValue) ?? 0;
    if (budget <= 0) errors.budget = 'Enter the budget.';
    else if (budget > BUDGET_MAX) errors.budget = 'That is more than a budget can hold.';
  }
  if (!draft.bills) return errors;
  if (draft.hours && rights.rate && (hoursStart(base, draft) || draft.rate !== base.rate) && !(Number(draft.rate) > 0)) errors.rate = 'Enter what the client pays per hour.';
  if (draft.hours && plan && Object.keys(planEdits).length > 0) {
    const problem = planProblem({ ...plan, ...planEdits }, today);
    if (problem) errors.plan = problem;
  }
  if (draft.fees && !base.fees && activeFeeIds?.length === 0) errors.fees = 'Add a fee or resume one, or turn this off.';
  if (draft.fixed && !(Number(draft.fixedPrice) > 0)) errors.fixedPrice = 'Enter the agreed price.';
  if (draft.email.trim() && !/^\S+@\S+\.\S+$/.test(draft.email.trim())) errors.email = 'Enter an email address.';
  if (draft.taxRate !== '' && (draft.taxRate < 0 || draft.taxRate > 100)) errors.taxRate = 'Enter a percent from 0 to 100.';
  return errors;
}

export interface BillingSave {
  /** A new client rate from today. */
  rate: number | null;
  project: Partial<Project> | null;
  plan: Partial<PlanDraft> | null;
  /** Retainers to pause. */
  pauseFees: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const orNull = <T extends object>(value: T): T | null => (Object.keys(value).length ? value : null);

/** Only what changed. Turning billing off sends no other billing edit: rates, fees and the plan are kept as they are. */
export function billingSave(state: BillingState): BillingSave {
  const { project, base, draft, plan, planEdits, activeFeeIds, rights, today } = state;
  const row: Partial<Project> = rights.project ? timeAndBudget(state) : {};
  if (!draft.bills) {
    if (base.bills && rights.project) row.bills_client = false;
    return { rate: null, project: orNull(row), plan: null, pauseFees: [] };
  }

  const rate = rights.rate && draft.hours && draft.rate !== '' && draft.rate !== base.rate ? draft.rate : null;
  if (rights.project) {
    if (!base.bills) row.bills_client = true;
    if (draft.hours !== base.hours) row.client_time_billing = draft.hours ? 'hourly' : 'included';
    // Set beside the rate, so it goes back to billable when this save switches the hours off.
    const workType = draft.hours ? draft.workType : base.hours ? 'client' : base.workType;
    if (workType !== base.workType) row.default_work_type = workType;
    if (rate !== null) row.hourly_rate = rate;
    const price = draft.fixed ? Number(draft.fixedPrice) : null;
    if (price !== (project.fixed_price ?? null)) row.fixed_price = price;
    if (draft.address.trim() !== base.address.trim()) row.billing_address = draft.address.trim() || null;
    if (draft.email.trim() !== base.email.trim()) row.billing_email = draft.email.trim() || null;
    if (draft.taxRate !== base.taxRate) row.tax_rate = draft.taxRate === '' ? null : draft.taxRate;
  }

  const planSave: Partial<PlanDraft> = {};
  if (plan && rights.plan) {
    const next: PlanDraft = { ...plan, ...planEdits };
    for (const key of Object.keys(planEdits) as (keyof PlanDraft)[]) {
      if (key !== 'payment_terms_days' && !draft.hours) continue;
      if (!same(next[key], plan[key])) Object.assign(planSave, { [key]: next[key] });
    }
    if (planSave.cap_mode === 'none' && plan.cap_value !== null) planSave.cap_value = null;
    // Drafting starts today, never on a date that passed while hours were not
    // billed. A changed trigger is left to the server, which does the same.
    if (hoursStart(base, draft) && next.hours_trigger !== 'manual' && !planSave.hours_trigger) planSave.starts_on = today;
  }

  return {
    rate,
    project: orNull(row),
    plan: orNull(planSave),
    pauseFees: rights.fees && base.fees && !draft.fees ? activeFeeIds ?? [] : [],
  };
}

export function nothingToSave(save: BillingSave): boolean {
  return save.rate === null && !save.project && !save.plan && save.pauseFees.length === 0;
}

export type SavePart = 'rate' | 'project' | 'plan' | 'fees';
export interface PartResult { part: SavePart; error?: string }

const PART_LABEL: Record<SavePart, string> = {
  rate: 'the client rate',
  project: 'how the project bills',
  plan: 'when drafts are made and the payment terms',
  fees: 'pausing the regular fees',
};
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** What to say when some of a save was refused: what was not saved and why, then what was. Null when all of it is in. */
export function saveProblem(results: PartResult[]): string | null {
  const failed = results.filter((result) => result.error !== undefined);
  if (failed.length === 0) return null;
  const saved = results.filter((result) => result.error === undefined);
  const reasons = [...new Set(failed.map((result) => result.error?.trim().replace(/\.$/, '')).filter(Boolean))];
  return [
    `Not saved: ${listJoin(failed.map((result) => PART_LABEL[result.part]))}.`,
    reasons.length ? `${sentence(reasons.join('. '))}.` : '',
    saved.length ? `Saved: ${listJoin(saved.map((result) => PART_LABEL[result.part]))}.` : '',
  ].filter(Boolean).join(' ');
}
