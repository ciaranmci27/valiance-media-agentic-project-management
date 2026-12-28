/**
 * Setting up how a project bills, on its own: what the Billing card says in
 * each state, what a save in the Billing window sends (and never sends), what
 * it says when part of it is refused, and how a new project starts.
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-billing-setup.ts
 */
import {
  billingDraftOf, billingErrors, billingRights, billingSave, billingSummary, currentRate, hoursWhen, mayEditBilling, nothingToSave,
  rateStart, saveProblem, setsTimeInBilling, type BillingDraft, type BillingFacts, type BillingState, type PlanDraft,
} from '@/components/projects/billing/billing-setup';
import { emptyProjectBasics, newProjectBilling, projectPayload, validateProjectBasics } from '@/lib/project-form';
import { MODULE_IDS } from '@/lib/modules/registry';
import type { AccessContext } from '@/lib/access-control';
import type { Project, ProjectBillingPlan, ProjectInvoice } from '@/lib/types';
import type { ProjectRetainerBundle } from '@/lib/supabase/queries';

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || detail === undefined ? '' : `\n     ${JSON.stringify(detail)}`}`);
}
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), { got, want });

const TODAY = '2026-12-25';
const project = (over: Partial<Project> = {}) => ({
  id: 'p', name: 'Site', status: 'active', bills_client: true, client_time_billing: 'hourly', hourly_rate: 150, fixed_price: null,
  hourly_tracking: true, time_tracking_enabled: true, billing_email: 'pay@example.test', billing_address: null, tax_rate: null, ...over,
}) as Project;
const plan = (over: Partial<ProjectBillingPlan> = {}): ProjectBillingPlan => ({
  project_id: 'p', payment_terms_days: 15, hours_trigger: 'days_of_month', days_of_month: [1, 16], every_weeks: 2, weeks_anchor: null,
  trigger_amount: null, cap_mode: 'none', cap_value: null, min_amount: 0, combine_with_retainer: true, paused: false,
  starts_on: '2026-10-01', ends_on: null, currency: 'USD', ...over,
});
const fees = (...list: Array<{ id: string; name: string; amount: number; status?: 'active' | 'paused'; end?: string }>): ProjectRetainerBundle => ({
  retainers: list.map((fee) => ({ id: fee.id, name: fee.name, project_id: 'p', billing_timing: 'advance', start_date: '2026-10-01', end_date: fee.end ?? null, status: fee.status ?? 'active', lead_days: 1, currency: 'USD' })),
  amounts: list.map((fee) => ({ id: `a-${fee.id}`, retainer_id: fee.id, amount: fee.amount, effective_date: '2026-10-01' })),
  periods: [], shares: [],
}) as unknown as ProjectRetainerBundle;
const invoice = (over: Partial<ProjectInvoice>, amount: number, type = 'fixed') => ({
  id: 'i', project_id: 'p', status: 'sent', currency: 'USD', amount, invoice_type: type, payments: [],
  line_items: [{ id: 'l', position: 0, item_type: type, amount, description: '', service_start_date: null, service_end_date: null, recurrence_frequency: null }], ...over,
}) as unknown as ProjectInvoice;
const all = { seeRate: true, seeDetails: true, timeOn: true };
const says = (over: Partial<BillingFacts> & { project: Project }) => {
  const summary = billingSummary({ rights: all, today: TODAY, currency: 'USD', plan: plan(), fees: fees(), invoices: [], forecast: [], runs: [], ...over });
  return { ...summary, text: summary.lines.map((line) => `${line.label}: ${line.text}`) };
};

// ── What the card says ────────────────────────────────────────────────
{
  const upcoming = (date: string, label: string, status = 'upcoming') => ({ date, status, sources: 'retainer', lines: [{ kind: 'retainer', label, amount: 1, estimated: false }] }) as never;
  eq('hours: the rate and when they are drafted', says({ project: project() }).text, ['Hours: $150/hr, drafted on the 1st and 16th', 'Payment: Due in 15 days']);
  eq('nothing blocks billing, nothing warned', says({ project: project() }).warnings, []);
  eq('a fee: its amount and next draft, a prorated month included', says({
    project: project({ client_time_billing: 'included' }), fees: fees({ id: 'f', name: 'Care', amount: 2000 }),
    forecast: [upcoming('2027-02-01', 'Care'), upcoming('2027-01-01', 'Care (prorated)'), upcoming('2026-12-28', 'Other')],
  }).text[0], 'Monthly fee: $2,000 on the 1st, next Jan 1');
  const later = fees({ id: 'f', name: 'Care', amount: 2000 });
  later.retainers[0].billing_timing = 'arrears';
  eq('a fee billed after its month says that', says({ project: project({ client_time_billing: 'included' }), fees: later }).text[0], 'Monthly fee: $2,000 after each month');
  eq('two fees go by name, a paused one says so, an ended one is gone', says({
    project: project({ client_time_billing: 'included' }),
    fees: fees({ id: 'a', name: 'Care', amount: 500 }, { id: 'b', name: 'Ads', amount: 99.5, status: 'paused' }, { id: 'c', name: 'Old', amount: 1, end: '2026-11-30' }),
  }).text.slice(0, 2), ['Care: $500 on the 1st', 'Ads: $99.50, paused']);
  const fixed = project({ client_time_billing: 'included', fixed_price: 12000 });
  eq('a fixed price: what is left, cancelled and other-currency invoices aside', says({
    project: fixed, invoices: [invoice({}, 8000), invoice({ status: 'cancelled' }, 1000), invoice({ currency: 'EUR' }, 500), invoice({}, 700, 'hourly')],
  }).text[0], 'Fixed price: $12,000, $4,000 left to invoice');
  eq('all of it invoiced', says({ project: fixed, invoices: [invoice({}, 12000)] }).text[0], 'Fixed price: $12,000, all invoiced');
  eq('invoices not loaded: no guess at what is left', says({ project: fixed, invoices: undefined }).text[0], 'Fixed price: $12,000');
  eq('billed with no way set: invoices are by hand', says({ project: project({ client_time_billing: 'included' }) }).text[0], 'Invoices: Made by hand');
  check('fees still unknown: nothing is claimed about them', !says({ project: project({ client_time_billing: 'included' }), fees: undefined }).text.some((line) => line.includes('by hand')));
  const off = says({ project: project({ bills_client: false }) });
  check('not billed says nothing more, whatever is kept', !off.billed && off.lines.length === 0 && off.warnings.length === 0, off);
  check('the home project is never billed', !says({ project: project({ is_home: true }) }).billed);

  const warned = (over: Partial<BillingFacts> & { project: Project }) => says(over).warnings.join(' ');
  check('no rate', /No client rate/.test(warned({ project: project({ hourly_rate: null }) })));
  const reader = says({ project: project({ hourly_rate: null, billing_email: null }), rights: { ...all, seeRate: false, seeDetails: false } });
  eq('someone who may not see the rate is not told there is none', [reader.text[0], reader.warnings], ['Hours: Billed by tracked time, drafted on the 1st and 16th', []]);
  check('no email anywhere', /No email/.test(warned({ project: project({ billing_email: null }) })));
  check('the primary client’s email is enough', warned({ project: project({ billing_email: null }), clientEmail: 'c@example.test' }) === '');
  check('a bill-to email without a primary client still cannot be sent to', /No primary client/.test(warned({ project: project(), hasClient: false })) && warned({ project: project(), hasClient: true }) === '');
  check('drafts paused', /paused/.test(warned({ project: project(), plan: plan({ paused: true }) })));
  const run = (outcome: string) => [{ outcome, run_date: '2026-12-16' }] as never;
  check('the last draft failed', /failed on Dec 16/.test(warned({ project: project(), runs: run('failed') })) && warned({ project: project(), runs: run('drafted') }) === '');
  check('time tracking off', /Time tracking is off/.test(warned({ project: project({ time_tracking_enabled: false }) })) && /Time tracking is off/.test(warned({ project: project(), rights: { ...all, timeOn: false } })));
  check('a completed project drafts nothing', /completed/.test(warned({ project: project({ status: 'completed' }) })));
  eq('when hours are drafted, each way', [
    plan({ hours_trigger: 'manual' }), plan({ hours_trigger: 'every_weeks', every_weeks: 1 }), plan({ hours_trigger: 'reaches_amount', trigger_amount: 500 }),
    plan({ hours_trigger: 'fixed_blocks', trigger_amount: 1000 }), plan({ days_of_month: [2, 31] }), plan({ ends_on: '2026-12-01' }),
  ].map((p) => hoursWhen(p, TODAY)), ['added to invoices by hand', 'drafted every week', 'drafted when they reach $500', 'drafted in blocks of $1,000', 'drafted on the 2nd and last day', 'drafts stopped Dec 1']);
  const rate = (hourly_rate: number, effective_at: string) => ({ hourly_rate, effective_at }) as never;
  const now = Date.parse('2026-12-25T12:00:00Z');
  eq('the schedule’s rate in force wins, a later one waits', currentRate({ hourly_rate: 100 }, [rate(200, '2027-01-01T00:00:00Z'), rate(160, '2026-12-01T00:00:00Z'), rate(90, '2026-01-01T00:00:00Z')], now), 160);
  const midnight = '2026-12-25T07:00:00.000Z';
  eq('a new rate covers all of today, unless one already started today or that is unknown', [
    rateStart([rate(90, '2026-01-01T00:00:00Z'), rate(9, '2027-01-01T00:00:00Z')], midnight, new Date(now)),
    rateStart([rate(90, '2026-12-25T09:00:00Z')], midnight, new Date(now)), rateStart(undefined, midnight, new Date(now)),
  ], [midnight, '2026-12-25T12:00:00.000Z', '2026-12-25T12:00:00.000Z']);
}

// ── Who may change what ───────────────────────────────────────────────
const access = (rights: string[], modules: readonly string[] = MODULE_IDS) => ({ member_id: 'm', role: 'member', status: 'active', modules, project_ids: [], app_permissions: rights, api_permissions: [] }) as unknown as AccessContext;
const owner = billingRights(access(['*']));
{
  const reader = billingRights(access(['invoices.read']));
  check('a reader gets no button, billed or not', !mayEditBilling(reader, true) && !mayEditBilling(reader, false) && reader.read);
  const invoicer = billingRights(access(['invoices.read', 'invoices.manage']));
  check('someone who manages invoices sets fees and drafts, never the project or its rate', invoicer.fees && invoicer.plan && !invoicer.project && !invoicer.rate && !invoicer.splits && mayEditBilling(invoicer, false));
  check('a plan that cannot be read is never edited', !billingRights(access(['invoices.manage'])).plan);
  const off = billingRights(access(['*'], MODULE_IDS.filter((id) => id !== 'billing')));
  const here = (rights: string[], home = false) => setsTimeInBilling(billingRights(access(rights)), { is_home: home });
  check('time and the budget are set in the window by whoever can open it and change the project', here(['*']) && here(['projects.manage', 'billing.manage', 'invoices.read']));
  check('everyone else keeps them in the project’s Settings', !here(['*'], true) && !setsTimeInBilling(off, {}) && !here(['projects.manage']) && !here(['projects.manage', 'billing.manage']) && !here(['billing.manage', 'invoices.read']));
  check('with Billing switched off, nobody changes anything', !mayEditBilling(off, true) && !off.read);
}

// ── What a save sends ─────────────────────────────────────────────────
{
  const send = (p: Project, edits: Partial<BillingDraft>, planEdits: Partial<PlanDraft> = {}, over: Partial<BillingState> = {}) => {
    const active = over.activeFeeIds === undefined ? [] : over.activeFeeIds;
    const base = billingDraftOf(p, p.hourly_rate, Boolean(active?.length));
    const state: BillingState = { project: p, base, draft: { ...base, ...edits }, plan: plan(), planEdits, activeFeeIds: active, rights: owner, today: TODAY, ...over };
    return { ...billingSave(state), errors: billingErrors(state) };
  };
  const parts = ({ rate, project: row, plan: schedule, pauseFees }: ReturnType<typeof send>) => ({ rate, project: row, plan: schedule, pauseFees });
  check('nothing changed, nothing sent', nothingToSave(send(project(), {})));
  eq('one field changed sends that field alone', parts(send(project(), { email: ' a@b.co ' })), { rate: null, project: { billing_email: 'a@b.co' }, plan: null, pauseFees: [] });
  eq('what new time starts as is sent alone', parts(send(project(), { workType: 'internal' })), { rate: null, project: { default_work_type: 'internal' }, plan: null, pauseFees: [] });
  eq('it shows what is saved, and goes back to billable with the hours', parts(send(project({ default_work_type: 'internal' }), { hours: false })), { rate: null, project: { client_time_billing: 'included', default_work_type: 'client' }, plan: null, pauseFees: [] });
  check('it stays while something else changes', !('default_work_type' in (send(project({ default_work_type: 'internal' }), { email: 'a@b.co' }).project ?? {})));
  const feeOnly = project({ client_time_billing: 'included', default_work_type: 'internal' });
  check('set over the API on a project that bills no hours, it is left alone', nothingToSave(send(feeOnly, {})) && !('default_work_type' in (send(feeOnly, { email: 'a@b.co' }).project ?? {})));
  eq('turning billing off sends only that, whatever else was edited', parts(send(project(), { bills: false, hours: false, rate: 1, fixed: true, fixedPrice: 5, fees: false }, { paused: true }, { activeFeeIds: ['f'] })),
    { rate: null, project: { bills_client: false }, plan: null, pauseFees: [] });
  check('switched on then off again on an unbilled project: nothing sent, so the hours field cannot turn it on', nothingToSave(send(project({ bills_client: false, client_time_billing: 'included' }), { bills: false, hours: true })));
  eq('hours on a new client project: billed, hourly, tracked and the rate, all at once',
    parts(send(project({ bills_client: false, client_time_billing: 'included', hourly_rate: null, time_tracking_enabled: false, hourly_tracking: false }), { bills: true, hours: true, rate: 120 }, {}, { plan: plan({ hours_trigger: 'manual' }) })),
    { rate: 120, project: { time_tracking_enabled: true, hourly_tracking: true, bills_client: true, client_time_billing: 'hourly', hourly_rate: 120 }, plan: null, pauseFees: [] });
  eq('billing back on with a kept schedule drafts from today, not from a date that passed', parts(send(project({ bills_client: false }), { bills: true })),
    { rate: null, project: { bills_client: true }, plan: { starts_on: TODAY }, pauseFees: [] });
  eq('a new trigger leaves its start to the server', send(project({ bills_client: false }), { bills: true }, { hours_trigger: 'reaches_amount', trigger_amount: 500 }).plan, { hours_trigger: 'reaches_amount', trigger_amount: 500 });
  eq('no limit clears the old limit', send(project(), {}, { cap_mode: 'none' }, { plan: plan({ cap_mode: 'amount', cap_value: 900 }) }).plan, { cap_mode: 'none', cap_value: null });
  eq('hours off: only the terms of the plan are saved', send(project(), { hours: false }, { paused: true, payment_terms_days: 30 }).plan, { payment_terms_days: 30 });
  eq('a plan that did not load is never written', send(project(), {}, { payment_terms_days: 30 }, { plan: null }).plan, null);
  eq('regular fee off pauses the active ones', send(project(), { fees: false }, {}, { activeFeeIds: ['a', 'b'] }).pauseFees, ['a', 'b']);
  eq('fixed price off clears it', send(project({ fixed_price: 900 }), { fixed: false }).project, { fixed_price: null });
  const invoicer = billingRights(access(['invoices.read', 'invoices.manage']));
  eq('without the right to the project, only the plan goes out', parts(send(project(), { email: 'x@y.co', rate: 9 }, { payment_terms_days: 7 }, { rights: invoicer })), { rate: null, project: null, plan: { payment_terms_days: 7 }, pauseFees: [] });

  // Time tracking and the budget belong to a project, billed or not.
  const unbilled = project({ bills_client: false, client_time_billing: 'included' });
  const row = (p: Project, edits: Partial<BillingDraft>, over: Partial<BillingState> = {}) => send(p, edits, {}, over).project;
  eq('time tracking is switched for a project nobody is billed for, and that alone is sent', row(unbilled, { track: false }), { time_tracking_enabled: false, hourly_tracking: false });
  eq('a budget too', [row(unbilled, { budgetType: 'hours', budgetValue: '40' }), row(project({ budget_type: 'amount', budget_value: 5000 }), { budgetValue: '6000.50' })],
    [{ budget_type: 'hours', budget_value: 40 }, { budget_type: 'amount', budget_value: 6000.5 }]);
  eq('taken off, both its parts are cleared', row(project({ budget_type: 'hours', budget_value: 40 }), { budgetType: '' }), { budget_type: null, budget_value: null });
  eq('billing off and a new budget go out together', row(project(), { bills: false, budgetType: 'amount', budgetValue: '900' }), { budget_type: 'amount', budget_value: 900, bills_client: false });
  eq('hours cannot start being billed with tracking switched off in the same visit', row(project({ bills_client: false }), { bills: true, track: false }), { bills_client: true });
  const untracked = project({ time_tracking_enabled: false, hourly_tracking: false });
  check('hours billed with tracking off stay as they are until someone turns it on', nothingToSave(send(untracked, {})) && send(untracked, { track: true }).project?.time_tracking_enabled === true);
  check('with the Time module off, tracking is left alone', nothingToSave(send(unbilled, { track: false }, {}, { rights: { ...owner, timeOn: false } })));
  check('without the right to the project, neither is sent', nothingToSave(send(unbilled, { track: false, budgetType: 'hours', budgetValue: '4' }, {}, { rights: { ...owner, project: false } })));
  eq('a budget needs its number, unless it was saved without one', [
    send(unbilled, { budgetType: 'amount' }).errors.budget, send(unbilled, { budgetType: 'amount', budgetValue: '.' }).errors.budget, send(project({ budget_type: 'hours', budget_value: null }), {}).errors.budget,
  ], ['Enter the budget.', 'Enter the budget.', undefined]);
  const typed = (budgetValue: string) => { const sent = send(unbilled, { budgetType: 'amount', budgetValue }); return sent.errors.budget ?? sent.project?.budget_value; };
  eq('it is checked as it is stored: to the cent, and within what a budget can hold', [typed('0.001'), typed('12.345'), typed('9999999999'), typed('99999999999')],
    ['Enter the budget.', 12.35, 9999999999, 'That is more than a budget can hold.']);

  const errors = (edits: Partial<BillingDraft>, planEdits: Partial<PlanDraft> = {}, p = project()) => Object.keys(send(p, edits, planEdits).errors);
  const small = (over: Partial<ProjectBillingPlan>) => send(project(), {}, { min_amount: 500 }, { plan: plan({ hours_trigger: 'every_weeks', weeks_anchor: TODAY, ends_on: null, cap_mode: 'amount', cap_value: 400, ...over }) }).errors.plan ?? '';
  check('a limit under the smallest draft would never draft', /nothing would be drafted/.test(small({})) && [small({ cap_value: 500 }), small({ cap_mode: 'none' }), small({ hours_trigger: 'reaches_amount', trigger_amount: 900 })].every((text) => text === ''));
  eq('what is missing is named', [
    errors({ rate: '' }), errors({ fixed: true }), errors({ fees: true }), errors({ email: 'nope' }), errors({ taxRate: 101 }), errors({}, { days_of_month: [] }),
    errors({ bills: true, hours: true }, {}, project({ bills_client: false, client_time_billing: 'included', hourly_rate: null })), errors({ bills: false, email: 'nope' }),
  ], [['rate'], ['fixedPrice'], ['fees'], ['email'], ['taxRate'], ['plan'], ['rate'], []]);

  eq('all saved: nothing to say', saveProblem([{ part: 'rate' }, { part: 'project' }]), null);
  eq('part refused: what was not saved, why, and what was', saveProblem([{ part: 'rate' }, { part: 'plan', error: 'Not allowed to change billing on this project' }]),
    'Not saved: when drafts are made and the payment terms. Not allowed to change billing on this project. Saved: the client rate.');
}

// ── A new project ─────────────────────────────────────────────────────
{
  const rights = { manageBilling: true, manageMembers: true, manageContacts: true, timeOn: true };
  const make = (billing: 'none' | 'hourly' | 'fee' | 'fixed', amount: number | '' = '') => ({ ...emptyProjectBasics('m'), name: 'Site', billing, billingAmount: amount });
  const row = projectPayload(make('hourly', 90), rights, null, 'm');
  check('by the hour: billed, with its rate, and time is tracked', row.bills_client === undefined && row.client_time_billing === 'hourly' && row.hourly_rate === 90 && row.time_tracking_enabled === true, row);
  eq('nothing chosen leaves it to the database', newProjectBilling('none', ''), { client_time_billing: 'included' });
  eq('hourly turns billing on by itself', newProjectBilling('hourly', 100), { client_time_billing: 'hourly', hourly_rate: 100 });
  eq('a fixed price', newProjectBilling('fixed', 5000), { bills_client: true, client_time_billing: 'included', fixed_price: 5000 });
  check('not billed is left to the database, which starts it so', !('bills_client' in projectPayload(make('none'), rights, null, 'm')));
  check('without the billing right, billing is not sent and time stays as chosen', !('bills_client' in projectPayload(make('hourly', 90), { ...rights, manageBilling: false }, null, 'm')) && projectPayload(make('hourly', 90), { ...rights, manageBilling: false }, null, 'm').time_tracking_enabled === false);
  const edit = projectPayload(make('none'), rights, { member_ids: ['m'] }, 'm');
  check('editing a project never touches how it bills', !['bills_client', 'client_time_billing', 'hourly_rate', 'fixed_price', 'billing_email', 'billing_address', 'tax_rate'].some((key) => key in edit), edit);
  check('a rate or amount is asked for', 'billingAmount' in validateProjectBasics(make('fee'), { creating: true, rights }) && !('billingAmount' in validateProjectBasics(make('none'), { creating: true, rights })));
}

console.log(failures ? `\n${failures} failed` : '\nAll billing setup checks passed');
process.exit(failures ? 1 : 0);
