import type { EndpointDoc } from '../docs-data';

const projectParam = { name: 'id', type: 'uuid', required: true, description: 'Project ID' };
const retainerParam = { name: 'retainerId', type: 'uuid', required: true, description: 'Retainer ID (in this project)' };
const READ = ['invoices.read', 'invoices.manage'];
const MANAGE = ['invoices.manage'];
const SETTINGS = ['settings.manage'];

/** Billing and money. */
export const MONEY_ENDPOINTS: EndpointDoc[] = [
  // Retainers
  {
    method: 'GET', path: '/api/v1/projects/:id/retainers', group: 'Retainers', scopes: READ,
    description: 'The project\'s retainers, oldest first, as { retainers, amounts, periods }: each retainer (name, billing_timing, start_date, end_date, status, lead_days, currency), its dated amounts, and the periods already handled (status generated or skipped, invoice_id). Revenue splits are not included (they need compensation.manage, which is not an API scope). MCP: list_retainers.',
    params: [projectParam],
  },
  {
    method: 'POST', path: '/api/v1/projects/:id/retainers', group: 'Retainers', scopes: MANAGE,
    description: 'Sets up a retainer (Billing > Retainers, Create). Adding one makes the project billed to a client (bills_client). Drafts then appear on their own each period, lead_days before the bill date, while the project is active and billed to a client; periods that come due while it is not are recorded as skipped and can be drafted by hand. link_lines ties lines already invoiced by hand to it, in the same transaction, so those periods never draft again. Takes Idempotency-Key. Answers 201 with the retainer. Revenue splits cannot be set over the API. MCP: create_retainer.',
    params: [projectParam],
    body: [
      { name: 'name', type: 'string', required: true, description: 'Shown on each invoice line' },
      { name: 'amount', type: 'number', required: true, description: 'The monthly amount from start_date (at least 0)' },
      { name: 'start_date', type: 'YYYY-MM-DD', required: true, description: 'First day of the first period' },
      { name: 'billing_timing', type: 'advance|arrears', required: false, description: 'advance (default): billed at the period start; arrears: the day after the period ends' },
      { name: 'end_date', type: 'YYYY-MM-DD|null', required: false, description: 'Last day; the final month prorates to it' },
      { name: 'status', type: 'active|paused', required: false, description: 'Default active' },
      { name: 'lead_days', type: 'number', required: false, description: '0-28, default 1' },
      { name: 'link_lines', type: '{ invoice_id, line_item_id }[]', required: false, description: 'Lines on this project\'s invoices that already billed a period' },
    ],
  },
  {
    method: 'PATCH', path: '/api/v1/projects/:id/retainers/:retainerId', group: 'Retainers', scopes: MANAGE,
    description: 'Edits a retainer: only the fields sent change. status paused stops new drafts and active resumes them; end_date ends it (the last month prorates). Moving start_date never bills a month one of its invoices already covers. The amount changes by date with POST .../amounts. 404 when the retainer is not in this project or is in Trash. MCP: update_retainer.',
    params: [projectParam, retainerParam],
    body: [
      { name: 'name', type: 'string', required: false, description: 'New name' },
      { name: 'billing_timing', type: 'advance|arrears', required: false, description: 'When each period is billed' },
      { name: 'start_date', type: 'YYYY-MM-DD', required: false, description: 'First day of the first period' },
      { name: 'end_date', type: 'YYYY-MM-DD|null', required: false, description: 'Last day; null for no end' },
      { name: 'status', type: 'active|paused', required: false, description: 'Pause or resume' },
      { name: 'lead_days', type: 'number', required: false, description: '0-28' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/projects/:id/retainers/:retainerId/amounts', group: 'Retainers', scopes: MANAGE,
    description: 'Schedules the retainer\'s amount from a date. An amount already set for that date is replaced; periods already invoiced keep theirs. Answers 201 with the dated amount. MCP: schedule_retainer_amount.',
    params: [projectParam, retainerParam],
    body: [
      { name: 'amount', type: 'number', required: true, description: 'At least 0' },
      { name: 'effective_date', type: 'YYYY-MM-DD', required: true, description: 'Periods from this date bill the new amount' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/projects/:id/retainers/due-periods', group: 'Retainers', scopes: MANAGE,
    description: 'Retainer periods whose bill date has come and that no invoice covers yet (the app\'s Due now list): retainer_id, retainer_name, billing_timing, period_start, period_end, bill_date, amount (prorated when partial), full_amount, prorated, description and skipped. MCP: list_due_retainer_periods.',
    params: [projectParam],
  },
  {
    method: 'POST', path: '/api/v1/projects/:id/retainers/:retainerId/periods', group: 'Retainers', scopes: MANAGE,
    description: 'Drafts the invoice for one period now, as the daily job would on its date. A skipped period is drafted; 409 when the period is already on an invoice; 400 when period_start is not one of the retainer\'s periods. Takes Idempotency-Key. Answers 201 with the draft invoice (not sent). MCP: draft_retainer_invoice.',
    params: [projectParam, retainerParam],
    body: [{ name: 'period_start', type: 'YYYY-MM-DD', required: true, description: 'The period\'s first day (GET .../retainers/due-periods)' }],
  },

  // Billing plan
  {
    method: 'GET', path: '/api/v1/projects/:id/billing-plan', group: 'Billing Plans', scopes: READ,
    description: 'The project\'s billing plan: payment_terms_days, hours_trigger (manual, days_of_month, every_weeks, reaches_amount, fixed_blocks), days_of_month, every_weeks, weeks_anchor, trigger_amount, cap_mode, cap_value, min_amount, combine_with_retainer, paused, starts_on, ends_on and currency. The defaults (manual, due on receipt) when none is saved. Hours are drafted by an hourly job, only while the project is active, bills_client is true and client_time_billing is hourly: on each scheduled day (in the workspace time zone) every approved hour from before it that no invoice holds, or when that work reaches trigger_amount. Hours approved late go on the next draft, once. Nothing is sent. Turning billing back on starts the plan that day, so a date that passed meanwhile is not drafted at once. MCP: get_billing_plan.',
    params: [projectParam],
  },
  {
    method: 'PATCH', path: '/api/v1/projects/:id/billing-plan', group: 'Billing Plans', scopes: MANAGE,
    description: 'Changes the billing plan (Billing > Hours): only the fields sent change. A new hours_trigger without starts_on starts today, so switching drafting on never drafts past dates. A plan drafts nothing on a project that is not active, not billed to a client or not billed by the hour (GET says when drafts are made). every_weeks needs weeks_anchor, reaches_amount and fixed_blocks need trigger_amount, a cap_mode other than none needs cap_value (400 otherwise). On a schedule, a cap_mode amount under min_amount is refused (400 cap_under_minimum): nothing would be drafted. Answers the saved plan. MCP: update_billing_plan.',
    params: [projectParam],
    body: [
      { name: 'payment_terms_days', type: 'number', required: false, description: '0-120 days until an invoice is due (0 = on receipt)' },
      { name: 'hours_trigger', type: 'manual|days_of_month|every_weeks|reaches_amount|fixed_blocks', required: false, description: 'When approved hours are drafted' },
      { name: 'days_of_month', type: 'number[]', required: false, description: '1 to 4 days, 1-31 (31 = the last day)' },
      { name: 'every_weeks', type: 'number', required: false, description: '1-12' },
      { name: 'weeks_anchor', type: 'YYYY-MM-DD|null', required: false, description: 'A date the weekly cycle runs from' },
      { name: 'trigger_amount', type: 'number|null', required: false, description: 'The amount that triggers a draft (reaches_amount, fixed_blocks)' },
      { name: 'cap_mode', type: 'none|amount|hours', required: false, description: 'A cap on each draft' },
      { name: 'cap_value', type: 'number|null', required: false, description: 'The cap' },
      { name: 'min_amount', type: 'number', required: false, description: 'Below this, no draft is made' },
      { name: 'combine_with_retainer', type: 'boolean', required: false, description: 'Hours ride on the retainer\'s invoice when they fall on the same date' },
      { name: 'paused', type: 'boolean', required: false, description: 'Stops scheduled drafts' },
      { name: 'starts_on', type: 'YYYY-MM-DD|null', required: false, description: 'Nothing is drafted before it' },
      { name: 'ends_on', type: 'YYYY-MM-DD|null', required: false, description: 'Nothing is drafted after it' },
    ],
  },

  // Company invoice details
  {
    method: 'GET', path: '/api/v1/billing/invoice-details', group: 'Billing Settings', scopes: SETTINGS,
    description: 'The company details every invoice PDF carries (Settings > Billing > Invoice details): business_name, business_address, business_email, business_phone, payment_terms, payment_instructions and default_invoice_notes. 403 MODULE_OFF with Client invoicing off. MCP: get_invoice_details.',
  },
  {
    method: 'PATCH', path: '/api/v1/billing/invoice-details', group: 'Billing Settings', scopes: SETTINGS,
    description: 'Changes the company\'s invoice details: only the fields sent change, trimmed; a blank payment_terms becomes Upon receipt. Invoice PDFs made afterwards carry them. Answers the saved details. MCP: update_invoice_details.',
    body: [
      { name: 'business_name', type: 'string', required: false, description: 'At most 200 characters' },
      { name: 'business_address', type: 'string', required: false, description: 'At most 1,000 characters' },
      { name: 'business_email', type: 'string', required: false, description: 'At most 320 characters' },
      { name: 'business_phone', type: 'string', required: false, description: 'At most 50 characters' },
      { name: 'payment_terms', type: 'string', required: false, description: 'At most 200 characters' },
      { name: 'payment_instructions', type: 'string', required: false, description: 'At most 500 characters' },
      { name: 'default_invoice_notes', type: 'string', required: false, description: 'At most 300 characters' },
    ],
  },

  // Hour approvals
  {
    method: 'GET', path: '/api/v1/time/hour-approvals', group: 'Time Entries', scopes: SETTINGS,
    description: 'Whether people\'s finished hours approve as they are logged: { auto_approve_human_hours } (true, the default) or wait for someone who approves time (false). Agent hours always wait; an Owner\'s own never do. 403 MODULE_OFF unless Time tracking and Client invoicing or Team pay are on. MCP: get_hour_approvals.',
  },
  {
    method: 'PATCH', path: '/api/v1/time/hour-approvals', group: 'Time Entries', scopes: SETTINGS,
    description: 'Turns auto-approval of people\'s hours on or off (Settings > Billing > Hour approvals). Applies to sessions finished from then on; entries already logged keep their status. Answers { auto_approve_human_hours }. MCP: set_hour_approvals.',
    body: [{ name: 'auto_approve_human_hours', type: 'boolean', required: true, description: 'true: approve as logged; false: wait for review' }],
  },

  // Team pay
  {
    method: 'POST', path: '/api/v1/payroll/rates', group: 'Payroll', scopes: ['compensation.manage (a person only, never an agent)'],
    description: 'Schedules a team member\'s pay rate from a date (Finances > Payroll, Schedule rate): their time from effective_at that is not paid out yet takes the new rate. Answers 201 { rate, updated_entries }. A person\'s own API key only (403 people_only for an agent; a connected AI tool never carries the scope). Owners and AI agents are never paid (409 not_payable). 403 MODULE_OFF while Team pay is off. MCP: schedule_pay_rate.',
    body: [
      { name: 'member_id', type: 'uuid', required: true, description: 'The team member' },
      { name: 'hourly_rate', type: 'number', required: true, description: 'Pay per hour, at least 0' },
      { name: 'effective_at', type: 'string', required: true, description: 'YYYY-MM-DD or an ISO time with offset' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/payroll/adjustments', group: 'Payroll', scopes: ['compensation.manage (a person only, never an agent)'],
    description: 'Records a bonus or a deduction for a team member (Finances > Payroll, Adjustment). Answers 201 with the adjustment. A person\'s own API key only (403 people_only for an agent; a connected AI tool never carries the scope). Owners and AI agents are never paid (409 not_payable). MCP: add_pay_adjustment.',
    body: [
      { name: 'member_id', type: 'uuid', required: true, description: 'The team member' },
      { name: 'adjustment_type', type: 'bonus|deduction', required: true, description: 'Adds to or takes from what they are owed' },
      { name: 'amount', type: 'number', required: true, description: 'Positive' },
      { name: 'effective_date', type: 'YYYY-MM-DD', required: true, description: 'The day it counts' },
      { name: 'project_id', type: 'uuid|null', required: false, description: 'The project it is for, if any' },
      { name: 'description', type: 'string', required: false, description: 'A note' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/payroll/payouts', group: 'Payroll', scopes: ['payouts.manage (a person only, never an agent)'],
    description: 'Records a payout to a team member and how it splits (Finances > Payroll, Record payout), in one transaction: each allocation names one time_entry_id, adjustment_id or share_earning_id with allocated_amount; together they equal the amount, belong to the payee and pay no source twice (409 with the reason otherwise). Answers 201 with the payout. A person\'s own API key only (403 people_only for an agent; a connected AI tool never carries the scope). MCP: record_payout.',
    body: [
      { name: 'member_id', type: 'uuid', required: true, description: 'The team member paid' },
      { name: 'payment_date', type: 'YYYY-MM-DD', required: true, description: 'When it was paid' },
      { name: 'amount', type: 'number', required: true, description: 'Positive' },
      { name: 'payment_method', type: 'string', required: false, description: 'For example bank transfer' },
      { name: 'reference', type: 'string', required: false, description: 'A reference' },
      { name: 'notes', type: 'string', required: false, description: 'Notes' },
      { name: 'allocations', type: '{ time_entry_id | adjustment_id | share_earning_id, allocated_amount }[]', required: true, description: 'What it pays' },
    ],
  },
];
