import { z } from 'zod';
import { dayOffSchema } from '../template-dates';
import { holidaysSchema, weekdaysSchema } from '../working-days';
import { clearableDate, longText, nameText } from './shared';

export const PROJECT_DATE_ERROR = 'The due date is before the start date.';
const dateIssue = { path: ['due_date'], message: PROJECT_DATE_ERROR };
function orderedDates({ start_date, due_date }: { start_date?: string | null; due_date?: string | null }) {
  return !start_date || !due_date || start_date <= due_date;
}

export const calendarSchema = z.object({
  weekdays: weekdaysSchema,
  holidays: holidaysSchema,
  policy: z.enum(['warn', 'consume', 'preserve']),
  day_off: dayOffSchema.nullable().optional(),
  use_workspace_days: z.boolean().optional(),
}).strict();
export const deliverySchema = z.object({
  lead_id: z.string().uuid().nullable().optional(),
  project_brief: z.string().trim().max(4000).optional(),
  delivery_health: z.enum(['on_track','at_risk','off_track']).nullable().optional(),
  health_note: z.string().trim().max(2000).optional(),
  schedule_calendar: calendarSchema.nullable().optional(),
});

export const projectDatesSchema = z.object({
  start_date: clearableDate.nullable().optional(),
  due_date: clearableDate.nullable().optional(),
}).refine(orderedDates, dateIssue);

export const DELIVERY_CREATE_ERROR = 'Set delivery details after creating the project.';
const patchOnly = z.never({ error: DELIVERY_CREATE_ERROR }).optional();
/** Billing, as the Edit project panel sets it. */
const projectBilling = {
  // Left out, turning on hourly billing, a fixed price or a retainer turns it on (pm.apply_project_billing).
  bills_client: z.boolean().optional(),
  default_work_type: z.enum(['client', 'internal']).optional(),
  fixed_price: z.number().min(0).max(9_999_999_999).nullable().optional(),
  hourly_rate: z.number().min(0).max(99_999_999).nullable().optional(),
  budget_type: z.enum(['hours', 'amount']).nullable().optional(),
  budget_value: z.number().min(0).max(9_999_999_999).nullable().optional(),
  billing_address: z.string().max(2000).nullable().optional(),
  billing_email: z.string().max(320).nullable().optional(),
  tax_rate: z.number().min(0).max(100).nullable().optional(),
};

export const createProjectSchema = z.object({
  lead_id: patchOnly,
  project_brief: patchOnly,
  delivery_health: patchOnly,
  health_note: patchOnly,
  schedule_calendar: patchOnly,
  name: nameText(),
  description: longText().default(''),
  color: z.string().regex(/^(#[0-9a-fA-F]{6})?$/).default(''),
  status: z.enum(['active', 'completed', 'archived']).default('active'),
  start_date: clearableDate.nullable().default(null),
  due_date: clearableDate.nullable().default(null),
  hourly_tracking: z.boolean().default(false),
  time_tracking_enabled: z.boolean().default(false),
  client_time_billing: z.enum(['hourly', 'included']).default('included'),
  // Billing, as an update takes it; only with billing.manage on the key (else listed in meta.ignored_fields).
  ...projectBilling,
  autonomous_enabled: z.boolean().default(false),
  auto_merge_enabled: z.boolean().default(false),
  integration_branch: z.string().trim().min(1).default('dev'),
  production_branch: z.string().trim().min(1).default('main'),
  suggestion_queue_cap: z.number().int().min(1).default(10),
  audit_interval_hours: z.number().int().min(1).default(4),
  // Must not exceed suggestion_queue_cap; the DB constraint enforces the pair.
  suggestions_per_cycle: z.number().int().min(1).default(3),
  repo_path: z.string().nullable().optional(),
  member_ids: z.array(z.string().uuid()).default([]),
  contact_id: z.string().uuid().nullable().default(null),
  contact: z.object({
    name: nameText(),
    email: z.string().default(''),
    phone: z.string().default(''),
    company: z.string().default(''),
  }).optional(),
}).refine(orderedDates, dateIssue);

export const updateProjectSchema = z.object({
  ...deliverySchema.shape,
  name: nameText().optional(),
  description: longText().optional(),
  color: z.string().regex(/^(#[0-9a-fA-F]{6})?$/).optional(),
  status: z.enum(['active', 'completed', 'archived']).optional(),
  start_date: clearableDate.nullable().optional(),
  due_date: clearableDate.nullable().optional(),
  hourly_tracking: z.boolean().optional(),
  time_tracking_enabled: z.boolean().optional(),
  client_time_billing: z.enum(['hourly', 'included']).optional(),
  autonomous_enabled: z.boolean().optional(),
  auto_merge_enabled: z.boolean().optional(),
  integration_branch: z.string().trim().min(1).optional(),
  production_branch: z.string().trim().min(1).optional(),
  suggestion_queue_cap: z.number().int().min(1).optional(),
  audit_interval_hours: z.number().int().min(1).optional(),
  suggestions_per_cycle: z.number().int().min(1).optional(),
  repo_path: z.string().nullable().optional(),
  member_ids: z.array(z.string().uuid()).optional(),
  // Only with billing.manage on the key (else listed in meta.ignored_fields).
  ...projectBilling,
}).refine(orderedDates, dateIssue);
