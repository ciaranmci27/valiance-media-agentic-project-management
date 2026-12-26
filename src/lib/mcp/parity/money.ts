import { z } from 'zod';
import { idempotencyKeyInput, routeTool, type PmTool } from '../core';
import { calendarDate, nameText } from '@/lib/schemas/shared';
import { atLeastOne, id } from './shared';

/**
 * Billing and money. Money writes need invoices.manage or settings.manage,
 * which no agent holds by default: an Owner grants them on purpose. Revenue
 * splits are not set over the API. Team pay (rates, adjustments, payouts)
 * needs compensation.manage or payouts.manage and is a person's only: an
 * agent's key is refused (people_only).
 */

const PAY_PERSON_ONLY = 'A person\'s own API key only (a connected AI tool never carries these scopes), never an agent: an agent never changes anyone\'s pay. Owners and AI agents are never paid (409 not_payable).';
const memberId = id('member_id').describe('The team member paid (list_team_members)');

const retainerTiming = z.enum(['advance', 'arrears']).describe('advance: billed at the period start for the coming month; arrears: the day after the period ends');
const retainerStatus = z.enum(['active', 'paused']);
const leadDays = z.number().int().min(0).max(28).describe('Days before the bill date the draft appears (0-28, default 1)');

const PLAN_FIELDS = [
  'payment_terms_days', 'hours_trigger', 'days_of_month', 'every_weeks', 'weeks_anchor', 'trigger_amount',
  'cap_mode', 'cap_value', 'min_amount', 'combine_with_retainer', 'paused', 'starts_on', 'ends_on',
];
const INVOICE_DETAIL_FIELDS = [
  'business_name', 'business_address', 'business_email', 'business_phone',
  'payment_terms', 'payment_instructions', 'default_invoice_notes',
];
const RETAINER_FIELDS = ['name', 'billing_timing', 'start_date', 'end_date', 'status', 'lead_days'];

export const MONEY_TOOLS: PmTool[] = [
  // Hours not billed yet
  routeTool({
    name: 'get_unbilled_hours',
    lead: 'Tracked hours a project has not invoiced yet, with amount.',
    progressLabel: 'Reading unbilled hours',
    detail: 'The same hours and amount the invoice form offers under Add tracked time: approved client time, less what is paid and what a draft, sent or overdue invoice already holds. from and to keep the sessions that started on those days, in the answered timezone. bills_by_the_hour false: the project does not bill time, so it is always 0. unpaid, overdue and not_invoiced are what the project owes and what is still to invoice (drafts, hours and the rest of a fixed price), whatever from and to say: use them for those questions. Totals only, never who worked. Use get_earned_work for all work done, billed or not.',
    input: z.object({
      project_id: id('project_id'),
      from: calendarDate.optional().describe('First day, YYYY-MM-DD. Left out: from the start'),
      to: calendarDate.optional().describe('Last day, YYYY-MM-DD. Left out: up to now'),
    }).strict(),
    permission: 'invoices.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/unbilled-hours',
    request: ({ project_id, ...query }) => ({ params: { id: project_id }, query }),
  }),

  // Retainers
  routeTool({
    name: 'list_retainers',
    lead: "List a project's retainers with amounts and periods.",
    progressLabel: 'Listing retainers',
    detail: 'Answers { retainers, amounts, periods }: each retainer (name, billing_timing, start_date, end_date, status, lead_days, currency), its dated amounts, and the periods already handled (generated or skipped, with invoice_id). Revenue splits are not included.',
    input: z.object({ project_id: id('project_id') }).strict(),
    permission: 'invoices.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/retainers',
    request: ({ project_id }) => ({ params: { id: project_id } }),
  }),
  routeTool({
    name: 'create_retainer',
    lead: 'Set up a monthly retainer on a project.',
    progressLabel: 'Creating a retainer',
    detail: 'Like Billing > Retainers, Create: name, the first amount (from start_date), billing_timing, end_date, status and lead_days. Adding one makes the project billed to a client. Drafts then appear on their own each period while it is active and billed. link_lines ties lines you already invoiced by hand to it, so those periods never draft again. Revenue splits cannot be set here.',
    input: z.object({
      project_id: id('project_id'),
      name: nameText(),
      amount: z.number().min(0).describe('The monthly amount, from start_date'),
      start_date: calendarDate.describe('First day of the first period, YYYY-MM-DD'),
      billing_timing: retainerTiming.optional(),
      end_date: calendarDate.nullable().optional().describe('Last day; the final month prorates to it'),
      status: retainerStatus.optional(),
      lead_days: leadDays.optional(),
      link_lines: z.array(z.object({ invoice_id: id('invoice_id'), line_item_id: z.string().min(1).max(200) }).strict()).max(500).optional()
        .describe('Lines on this project\'s invoices that already billed a period'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'invoices.manage',
    method: 'POST',
    path: '/api/v1/projects/{id}/retainers',
    request: ({ project_id, ...body }) => ({ params: { id: project_id }, body }),
  }),
  routeTool({
    name: 'update_retainer',
    lead: 'Edit, pause, resume or end a retainer.',
    progressLabel: 'Updating a retainer',
    detail: 'Only the fields sent change. status paused stops new drafts; active resumes them. end_date ends it (the last month prorates). Change its amount by date with schedule_retainer_amount instead.',
    input: z.object({
      project_id: id('project_id'),
      retainer_id: id('retainer_id'),
      name: nameText().optional(),
      billing_timing: retainerTiming.optional(),
      start_date: calendarDate.optional(),
      end_date: calendarDate.nullable().optional(),
      status: retainerStatus.optional(),
      lead_days: leadDays.optional(),
    }).strict().refine(atLeastOne(RETAINER_FIELDS), { message: `Send at least one of: ${RETAINER_FIELDS.join(', ')}` }),
    permission: 'invoices.manage',
    method: 'PATCH',
    path: '/api/v1/projects/{id}/retainers/{retainerId}',
    request: ({ project_id, retainer_id, ...body }) => ({ params: { id: project_id, retainerId: retainer_id }, body }),
  }),
  routeTool({
    name: 'schedule_retainer_amount',
    lead: "Change a retainer's amount from a date.",
    progressLabel: 'Scheduling retainer amount',
    detail: 'Periods from effective_date on bill the new amount; an amount already set for that date is replaced. Periods already invoiced keep theirs. Answers the dated amount.',
    input: z.object({
      project_id: id('project_id'),
      retainer_id: id('retainer_id'),
      amount: z.number().min(0),
      effective_date: calendarDate.describe('YYYY-MM-DD'),
    }).strict(),
    permission: 'invoices.manage',
    method: 'POST',
    path: '/api/v1/projects/{id}/retainers/{retainerId}/amounts',
    idempotent: true,
    request: ({ project_id, retainer_id, ...body }) => ({ params: { id: project_id, retainerId: retainer_id }, body }),
  }),
  routeTool({
    name: 'list_due_retainer_periods',
    lead: 'List retainer periods that are due and not invoiced.',
    progressLabel: 'Listing due retainer periods',
    detail: 'The app\'s Due now list: retainer_id, retainer_name, period_start, period_end, bill_date, amount (prorated when partial), full_amount and skipped. Draft one with draft_retainer_invoice.',
    input: z.object({ project_id: id('project_id') }).strict(),
    permission: 'invoices.manage',
    method: 'GET',
    path: '/api/v1/projects/{id}/retainers/due-periods',
    request: ({ project_id }) => ({ params: { id: project_id } }),
  }),
  routeTool({
    name: 'draft_retainer_invoice',
    lead: 'Draft the invoice for one retainer period now.',
    progressLabel: 'Drafting a retainer invoice',
    detail: 'As the daily job would on its date. period_start is the period\'s first day (list_due_retainer_periods). A skipped period is drafted; one already on an invoice answers 409. Answers the draft invoice, which is not sent.',
    input: z.object({
      project_id: id('project_id'),
      retainer_id: id('retainer_id'),
      period_start: calendarDate.describe('YYYY-MM-DD'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'invoices.manage',
    method: 'POST',
    path: '/api/v1/projects/{id}/retainers/{retainerId}/periods',
    request: ({ project_id, retainer_id, ...body }) => ({ params: { id: project_id, retainerId: retainer_id }, body }),
  }),

  // Billing plan
  routeTool({
    name: 'get_billing_plan',
    lead: "Read a project's payment terms and hours billing.",
    progressLabel: 'Reading a billing plan',
    detail: 'payment_terms_days, hours_trigger (manual, days_of_month, every_weeks, reaches_amount, fixed_blocks) with its settings, cap_mode and cap_value, min_amount, combine_with_retainer, paused, starts_on, ends_on. The defaults when none is saved. Hours are drafted, never sent, on the scheduled day or once they reach trigger_amount, and only while the project is active, billed to a client (bills_client) and billed by the hour (client_time_billing hourly). Hours approved late go on the next draft.',
    input: z.object({ project_id: id('project_id') }).strict(),
    permission: 'invoices.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/billing-plan',
    request: ({ project_id }) => ({ params: { id: project_id } }),
  }),
  routeTool({
    name: 'update_billing_plan',
    lead: "Change a project's payment terms or hours billing.",
    progressLabel: 'Updating a billing plan',
    detail: 'Only the fields sent change. A new hours_trigger without starts_on starts today, so switching drafting on never drafts past dates. every_weeks needs weeks_anchor; reaches_amount and fixed_blocks need trigger_amount; a cap_mode other than none needs cap_value. Answers the saved plan.',
    input: z.object({
      project_id: id('project_id'),
      payment_terms_days: z.number().int().min(0).max(120).optional().describe('Days until an invoice is due (0 = on receipt)'),
      hours_trigger: z.enum(['manual', 'days_of_month', 'every_weeks', 'reaches_amount', 'fixed_blocks']).optional(),
      days_of_month: z.array(z.number().int().min(1).max(31)).min(1).max(4).optional().describe('1-31; 31 means the last day'),
      every_weeks: z.number().int().min(1).max(12).optional(),
      weeks_anchor: calendarDate.nullable().optional(),
      trigger_amount: z.number().positive().nullable().optional(),
      cap_mode: z.enum(['none', 'amount', 'hours']).optional(),
      cap_value: z.number().positive().nullable().optional(),
      min_amount: z.number().min(0).optional(),
      combine_with_retainer: z.boolean().optional(),
      paused: z.boolean().optional(),
      starts_on: calendarDate.nullable().optional(),
      ends_on: calendarDate.nullable().optional(),
    }).strict().refine(atLeastOne(PLAN_FIELDS), { message: `Send at least one of: ${PLAN_FIELDS.join(', ')}` }),
    permission: 'invoices.manage',
    method: 'PATCH',
    path: '/api/v1/projects/{id}/billing-plan',
    request: ({ project_id, ...body }) => ({ params: { id: project_id }, body }),
  }),

  // Company invoice details
  routeTool({
    name: 'get_invoice_details',
    lead: 'Read the company details printed on invoices.',
    progressLabel: 'Reading invoice details',
    detail: 'business_name, business_address, business_email, business_phone, payment_terms, payment_instructions and default_invoice_notes (Settings > Billing > Invoice details). Needs Client invoicing on.',
    input: z.object({}).strict(),
    permission: 'settings.manage',
    module: 'billing',
    method: 'GET',
    path: '/api/v1/billing/invoice-details',
    request: () => ({}),
  }),
  routeTool({
    name: 'update_invoice_details',
    lead: 'Change the company details printed on invoices.',
    progressLabel: 'Updating invoice details',
    detail: 'Only the fields sent change; every invoice PDF made afterwards carries them. A blank payment_terms becomes Upon receipt. payment_instructions at most 500 characters, default_invoice_notes at most 300. Answers the saved details.',
    input: z.object({
      business_name: z.string().max(200).optional(),
      business_address: z.string().max(1000).optional(),
      business_email: z.string().max(320).optional(),
      business_phone: z.string().max(50).optional(),
      payment_terms: z.string().max(200).optional(),
      payment_instructions: z.string().max(500).optional(),
      default_invoice_notes: z.string().max(300).optional(),
    }).strict().refine(atLeastOne(INVOICE_DETAIL_FIELDS), { message: `Send at least one of: ${INVOICE_DETAIL_FIELDS.join(', ')}` }),
    permission: 'settings.manage',
    module: 'billing',
    method: 'PATCH',
    path: '/api/v1/billing/invoice-details',
    request: (body) => ({ body }),
  }),

  // Hour approvals
  routeTool({
    name: 'get_hour_approvals',
    lead: "Read whether people's hours approve as logged.",
    progressLabel: 'Reading hour approvals',
    detail: 'auto_approve_human_hours: true means finished sessions approve at once; false means they wait for someone who approves time. Agent hours always wait; an Owner\'s own never do. Exists while Time tracking and Client invoicing or Team pay are on.',
    input: z.object({}).strict(),
    permission: 'settings.manage',
    module: 'time',
    method: 'GET',
    path: '/api/v1/time/hour-approvals',
    request: () => ({}),
  }),
  routeTool({
    name: 'set_hour_approvals',
    lead: "Turn auto-approval of people's hours on or off.",
    progressLabel: 'Setting hour approvals',
    detail: 'Settings > Billing > Hour approvals. Applies to sessions finished from now on; entries already logged keep their status. Answers { auto_approve_human_hours }.',
    input: z.object({ auto_approve_human_hours: z.boolean() }).strict(),
    permission: 'settings.manage',
    module: 'time',
    method: 'PATCH',
    path: '/api/v1/time/hour-approvals',
    request: (body) => ({ body }),
  }),

  // Team pay (Finances > Payroll)
  routeTool({
    name: 'schedule_pay_rate',
    lead: "Schedule a team member's pay rate from a date.",
    progressLabel: 'Scheduling pay rate',
    detail: `Finances > Payroll, Schedule rate: time from effective_at that is not paid out yet takes the new rate. Answers { rate, updated_entries }. ${PAY_PERSON_ONLY}`,
    input: z.object({
      member_id: memberId,
      hourly_rate: z.number().min(0).max(100000).describe('Pay per hour'),
      effective_at: z.string().min(10).max(40).describe('From when: YYYY-MM-DD or an ISO time with offset'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'compensation.manage',
    peopleOnly: true,
    module: 'team_pay',
    method: 'POST',
    path: '/api/v1/payroll/rates',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'add_pay_adjustment',
    lead: 'Record a bonus or a deduction for a team member.',
    progressLabel: 'Adding a pay adjustment',
    detail: `Finances > Payroll, Adjustment: adjustment_type bonus or deduction, a positive amount, the date it counts from and an optional project and note. Answers the adjustment. ${PAY_PERSON_ONLY}`,
    input: z.object({
      member_id: memberId,
      adjustment_type: z.enum(['bonus', 'deduction']),
      amount: z.number().positive().max(10000000),
      effective_date: calendarDate.describe('YYYY-MM-DD'),
      project_id: id('project_id').nullable().optional(),
      description: z.string().max(2000).optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'compensation.manage',
    peopleOnly: true,
    module: 'team_pay',
    method: 'POST',
    path: '/api/v1/payroll/adjustments',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'record_payout',
    lead: 'Record a payment to a team member and what it pays.',
    progressLabel: 'Recording payout',
    detail: `Finances > Payroll, Record payout: the amount, payment_date and how it splits across their approved time entries, adjustments and share earnings (allocations, each naming one source; they must add up to the amount, and no source is paid twice). One transaction. Answers the payout. ${PAY_PERSON_ONLY}`,
    input: z.object({
      member_id: memberId,
      payment_date: calendarDate.describe('YYYY-MM-DD'),
      amount: z.number().positive().max(10000000),
      payment_method: z.string().max(200).optional(),
      reference: z.string().max(200).optional(),
      notes: z.string().max(2000).optional(),
      allocations: z.array(z.object({
        time_entry_id: id('time_entry_id').optional(),
        adjustment_id: id('adjustment_id').optional(),
        share_earning_id: id('share_earning_id').optional(),
        allocated_amount: z.number(),
      }).strict()).min(1).max(2000),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'payouts.manage',
    peopleOnly: true,
    module: 'team_pay',
    method: 'POST',
    path: '/api/v1/payroll/payouts',
    request: (body) => ({ body }),
  }),
];
