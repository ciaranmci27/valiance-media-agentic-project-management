import { z } from 'zod';
import { calendarDate } from './schemas/shared';

/**
 * Why work is late: a reason from the workspace's own list, who it waits on
 * and the details. A late step's new date and its reason are given together.
 * Pure and client-safe; lib/api/task-delays.ts reads and writes them.
 */

export const DELAY_REASON_NAME_MAX = 80;
export const DELAY_DETAILS_MAX = 1000;
export const WAITING_NAME_MAX = 120;
/** How many reasons a workspace can have to pick from. */
export const DELAY_REASONS_MAX = 60;
export const TELL_OWNER_MAX_DAYS = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (what: string) => z.string().regex(UUID, `${what} must be a UUID`);

/** Exactly one: someone on the team, a role of the work it belongs to, or anyone else by name. */
export const waitingOnSchema = z.union([
  z.object({ member_id: uuid('waiting_on.member_id') }).strict(),
  z.object({ role: z.string().trim().min(1).max(80) }).strict(),
  z.object({ name: z.string().trim().min(1).max(WAITING_NAME_MAX) }).strict(),
], { error: 'waiting_on is one of { member_id }, { role } or { name }' });
export type WaitingOnInput = z.output<typeof waitingOnSchema>;

const said = {
  reason_id: uuid('reason_id').nullable().optional(),
  waiting_on: waitingOnSchema.nullable().optional(),
  details: z.string().trim().max(DELAY_DETAILS_MAX, `Details are ${DELAY_DETAILS_MAX} characters at most`).nullable().optional(),
};
const says = (value: { reason_id?: unknown; waiting_on?: unknown; details?: unknown }) => !!(value.reason_id || value.waiting_on || value.details);
const SAY = 'Say why: a reason, who it waits on, or the details';

export const delayInputSchema = z.object(said).strict().refine(says, SAY);
export type DelayInput = z.output<typeof delayInputSchema>;
export const reportDelaySchema = z.object({ ...said, due_date: calendarDate.optional() }).strict().refine(says, SAY);
export type ReportDelayInput = z.output<typeof reportDelaySchema>;

const reasonFields = {
  name: z.string().trim().min(1, 'Name the reason').max(DELAY_REASON_NAME_MAX, `A reason is ${DELAY_REASON_NAME_MAX} characters at most`),
  needs_details: z.boolean().optional(),
  correction: z.boolean().optional(),
};
export const createDelayReasonSchema = z.object(reasonFields).strict();
export const updateDelayReasonSchema = z.object({
  ...reasonFields, name: reasonFields.name.optional(), archived: z.boolean().optional(),
  /** Where it goes in the list, from 1. */
  position: z.number().int().min(1).max(DELAY_REASONS_MAX).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'Send at least one field to change');
export type CreateDelayReasonInput = z.output<typeof createDelayReasonSchema>;
export type UpdateDelayReasonInput = z.output<typeof updateDelayReasonSchema>;

export interface DelayReason { id: string; name: string; needs_details: boolean; correction: boolean; archived: boolean }

export interface DelaySettings {
  /** A date that moves later needs a reason. */
  reason_required: boolean;
  /** Every reason needs details, not only the ones that say so. */
  details_required: boolean;
  /** Working days without an answer before the work's owner is told. Null: never. */
  tell_owner_after: number | null;
}
export const DEFAULT_DELAY_SETTINGS: DelaySettings = { reason_required: false, details_required: false, tell_owner_after: 2 };
export const delaySettingsSchema = z.object({
  reason_required: z.boolean().optional(), details_required: z.boolean().optional(),
  tell_owner_after: z.number().int().min(1).max(TELL_OWNER_MAX_DAYS).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'Send at least one setting to change');
export type DelaySettingsInput = z.output<typeof delaySettingsSchema>;

/** The answer of GET /delay-reasons: the list in its order, archived ones last. */
export interface DelayReasonsView { ready: boolean; reasons: DelayReason[]; settings: DelaySettings }

export function delaySettingsOf(stored: unknown): DelaySettings {
  const parsed = delaySettingsSchema.safeParse(stored);
  return parsed.success ? { ...DEFAULT_DELAY_SETTINGS, ...parsed.data } : DEFAULT_DELAY_SETTINGS;
}

export interface WaitingOn { kind: 'member' | 'role' | 'other'; member_id: string | null; role: string | null; name: string }

/** A delay as someone who may see it reads it. */
export interface TaskDelay {
  id: string;
  /** Null: the whole plan got later, not one step. */
  task_id: string | null;
  run_id: string | null;
  change_id: string | null;
  reason: { id: string; name: string; correction: boolean } | null;
  waiting_on: WaitingOn | null;
  /** Null when there are none, and for a guest (has_details says which). */
  details: string | null;
  has_details: boolean;
  due_from: string | null;
  /** Null: nobody knew the new date yet. */
  due_to: string | null;
  /** Working days it got later. */
  days: number | null;
  by: { id: string; name: string | null } | null;
  created_at: string;
  /** The change it explained was undone since, so nothing is late because of it. */
  undone: boolean;
  /** Said again since: what it says now is above, this is when it was first said. */
  first_said_at: string | null;
}

/** What a change made later, and by how much. task_id null: the whole plan. */
export interface LateBy { task_id: string | null; from: string; to: string; days: number }

/** What is still missing before a delay can be saved. Null: nothing. */
export function delayProblem(delay: DelayInput, reasons: readonly DelayReason[], settings: Pick<DelaySettings, 'reason_required' | 'details_required'>): { reason: string; field: string; message: string } | null {
  const reason = delay.reason_id ? reasons.find((entry) => entry.id === delay.reason_id) : null;
  if (delay.reason_id && !reason) return { reason: 'unknown_reason', field: 'delay.reason_id', message: 'That reason is not on the list any more. Pick another one.' };
  if (settings.reason_required && !reason) return { reason: 'reason_required', field: 'delay.reason_id', message: 'Pick a reason: this workspace asks for one when a date moves later.' };
  if ((settings.details_required || reason?.needs_details) && !delay.details) {
    return { reason: 'details_required', field: 'delay.details', message: reason && !settings.details_required ? `"${reason.name}" needs details. Say what happened.` : 'Say what happened: this workspace asks for details.' };
  }
  return null;
}

/** "Waiting on a supplier or vendor · Northwind Labels". Empty when only details were given. */
export const delayWords = (delay: Pick<TaskDelay, 'reason' | 'waiting_on'>): string => [delay.reason?.name, delay.waiting_on?.name].filter(Boolean).join(' · ');
