import type { InvoicePdfData, InvoicePdfOptions } from '@/lib/invoice-pdf/types';
import type { AgentProfile } from '@/lib/mcp/profiles';

export const CONTACT_ROLES = ['Client', 'Primary Contact', 'Technical Contact', 'Billing Contact', 'Stakeholder', 'Other'] as const;
export type ContactRole = typeof CONTACT_ROLES[number];

export interface Project {
  project_brief?: string;
  lead_id?: string | null;
  delivery_health?: 'on_track' | 'at_risk' | 'off_track' | null;
  health_note?: string;
  health_updated_at?: string | null;
  schedule_calendar?: import('./project-scheduling').ScheduleCalendar | null;
  id: string;
  name: string;
  description: string;
  color: string;
  status: 'active' | 'completed' | 'archived';
  /** The workspace's home project (Settings > Workspace > Projects): internal work that belongs to no client project. */
  is_home?: boolean;
  start_date: string | null;
  due_date: string | null;
  hourly_tracking: boolean;
  hourly_rate: number | null;
  time_tracking_enabled?: boolean;
  client_time_billing?: 'hourly' | 'included';
  /** The project is billed to a client. Off: nothing is drafted for it and new time is non-billable (lib/project-billing.ts). */
  bills_client?: boolean;
  /** What new time starts as while it is billed: billable (client) or not (internal). Billing > Tracked hours. */
  default_work_type?: 'client' | 'internal';
  /** The agreed fixed price, before tax. Null: no fixed price. */
  fixed_price?: number | null;
  budget_type: 'hours' | 'amount' | null;
  budget_value: number | null;
  autonomous_enabled: boolean;
  /** May the merge gate auto-merge green contained PRs on this project. */
  auto_merge_enabled: boolean;
  /** Where the dev agent clones, branches, and PRs; the only legal merge target. */
  integration_branch: string;
  /** Declared ship-to-users branch; the merge gate refuses it unconditionally. */
  production_branch: string;
  /** Max suggestions awaiting review (pending + needs_info) before an auditing agent pauses. */
  suggestion_queue_cap: number;
  /** Minimum hours between audit cycles on this project. */
  audit_interval_hours: number;
  // Case-insensitive regex over changed file paths; matches never auto-merge.
  // One source of truth shared by the merge gate and the app's lane forecasts.
  sensitive_paths?: string;
  suggestions_per_cycle: number;
  repo_path: string | null;
  billing_address?: string | null;
  billing_email?: string | null;
  tax_rate?: number | null;
  /** Per-project PDF rendering toggles. Optional in app types since older
   *  rows / demo data may not have it; readers should merge with
   *  DEFAULT_INVOICE_PDF_OPTIONS. */
  invoice_pdf_options?: InvoicePdfOptions;
  member_ids: string[];
  created_by?: string | null;
  archived_at?: string | null;
  /** The status unarchiving gives back; null while not archived or unknown. */
  status_before_archive?: 'active' | 'completed' | null;
  created_at: string;
  updated_at: string;
}

/** One row in the analytics exclusion list. Admin-managed list of IPs that
 *  should be filtered out of portal analytics by default — typically team
 *  members' home/office IPs and known dev environments. The label is free
 *  text so admins can tell entries apart in the settings UI. */
export interface ExcludedIp {
  ip: string;
  label: string;
}

export interface BusinessSettings {
  id: string;
  business_name: string;
  business_address: string;
  business_email: string;
  business_phone: string;
  payment_terms: string;
  payment_instructions: string;
  default_invoice_notes: string;
  excluded_ips: ExcludedIp[];
  api_enabled?: boolean;
  auto_approve_human_hours?: boolean;  // Default true; agent hours always queue for review
  created_at: string;
  updated_at: string;
}

export interface Contact {
  id: string;
  name: string;
  email: string;
  phone: string;
  company: string;
  notes: string;
  color: string;
  avatar_url: string;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * One of a contact's email addresses. The primary one is mirrored to
 * contacts.email by the database, both ways.
 */
export interface ContactEmail {
  id: string;
  contact_id: string;
  email: string;
  is_primary: boolean;
  label: string | null;
  created_at: string;
  updated_at: string;
}

/** An address row as the contact form edits it (no id = not saved yet). */
export interface ContactEmailDraft {
  id?: string;
  email: string;
  label: string | null;
  is_primary: boolean;
}

export interface ProjectContact {
  id: string;
  project_id: string;
  contact_id: string;
  role: string;
  custom_role: string | null;
  is_primary_client: boolean;
  created_at: string;
  contact?: Contact;
}

export interface Lead {
  id: string;
  name: string;
  email: string;
  phone: string;
  company: string;
  source: 'referral' | 'website' | 'social' | 'cold_outreach' | 'event' | 'network' | 'other';
  status: 'new' | 'contacted' | 'qualified' | 'proposal' | 'won' | 'lost';
  notes: string;
  assigned_to: string | null;
  member_ids: string[];
  contact_id: string | null;
  created_by?: string | null;
  archived_at?: string | null;
  created_at: string;
  updated_at: string;
}

export const LEAD_INTERACTION_TYPES = ['call', 'email', 'meeting', 'note', 'follow_up'] as const;
export type LeadInteractionType = typeof LEAD_INTERACTION_TYPES[number];

export interface LeadInteraction {
  id: string;
  lead_id: string;
  type: LeadInteractionType;
  title: string;
  description: string;
  occurred_at: string;
  scheduled_at: string | null;
  completed: boolean;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
}

export const LEAD_PROPOSAL_STATUSES = ['draft', 'sent', 'accepted', 'rejected'] as const;
export type LeadProposalStatus = typeof LEAD_PROPOSAL_STATUSES[number];

export interface LeadProposal {
  id: string;
  lead_id: string;
  title: string;
  description: string;
  estimated_value: number | null;
  status: LeadProposalStatus;
  sent_at: string | null;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================
// LEAD FIELDS
// ============================================================

export type LeadFieldType = 'text' | 'url' | 'textarea' | 'select' | 'multi_select';
export type LeadFieldCategory = 'Business Identity' | 'Opportunity' | 'Assessment' | 'Strategy';

export interface LeadFieldDefinition {
  key: string;
  label: string;
  type: LeadFieldType;
  category: LeadFieldCategory;
  options?: string[];
  allowCustom?: boolean;
  placeholder?: string;
}

export const LEAD_FIELD_DEFINITIONS: LeadFieldDefinition[] = [
  // Business Identity
  { key: 'website', label: 'Website', type: 'url', category: 'Business Identity', placeholder: 'https://example.com' },
  { key: 'industry', label: 'Industry', type: 'select', category: 'Business Identity', options: ['Tech', 'Healthcare', 'Retail', 'Hospitality', 'Real Estate', 'F&B', 'Entertainment', 'Education', 'Nonprofit', 'Professional Services', 'Construction', 'Fitness/Wellness', 'Automotive', 'Legal', 'Other'] },
  { key: 'product_service', label: 'Product / Service', type: 'text', category: 'Business Identity', placeholder: 'What they sell or provide' },
  { key: 'location', label: 'Location', type: 'text', category: 'Business Identity', placeholder: 'City, State' },

  // Opportunity
  { key: 'services_interested', label: 'Services Interested In', type: 'multi_select', category: 'Opportunity', options: ['Branding', 'Web Design', 'Web Dev', 'Social Media', 'Video', 'SEO', 'Paid Ads', 'Content Marketing', 'Email Marketing', 'Print Design', 'Photography', 'Consulting', 'Other'] },
  { key: 'budget_range', label: 'Budget Range', type: 'select', category: 'Opportunity', options: ['Under $1K', '$1K-$5K', '$5K-$15K', '$15K-$50K', '$50K-$100K', '$100K+'] },
  { key: 'timeline', label: 'Timeline', type: 'select', category: 'Opportunity', options: ['Immediate', '1-3 Months', '3-6 Months', '6+ Months', 'Exploratory'] },
  { key: 'referred_by', label: 'Referred By', type: 'text', category: 'Opportunity', placeholder: 'Name or source' },

  // Assessment
  { key: 'priority', label: 'Priority', type: 'select', category: 'Assessment', options: ['Hot', 'Warm', 'Cold'] },
  { key: 'pros', label: 'Pros', type: 'multi_select', category: 'Assessment', allowCustom: true, options: ['Clear Vision', 'Good Budget', 'Long-term Potential', 'Quick Decision Maker', 'Aligned Values', 'Exciting Brand', 'Growth Trajectory', 'Easy to Work With'] },
  { key: 'cons', label: 'Cons', type: 'multi_select', category: 'Assessment', allowCustom: true, options: ['Unclear Requirements', 'Low Budget', 'Difficult Timeline', 'Too Many Stakeholders', 'Scope Creep Risk', 'Unrealistic Expectations', 'Poor Communication', 'High Maintenance'] },

  // Strategy
  { key: 'goals', label: 'Goals', type: 'textarea', category: 'Strategy', placeholder: 'What are they trying to achieve?' },
  { key: 'pain_points', label: 'Pain Points', type: 'textarea', category: 'Strategy', placeholder: 'What problems are they facing?' },
  { key: 'first_analysis', label: 'First Analysis', type: 'textarea', category: 'Strategy', placeholder: 'Initial assessment and observations' },
];

export interface LeadField {
  id: string;
  lead_id: string;
  field_key: string;
  value: string;
  created_at: string;
  updated_at: string;
}

export interface LeadContact {
  id: string;
  lead_id: string;
  contact_id: string;
  role: string;
  custom_role: string | null;
  is_primary_client: boolean;
  created_at: string;
  contact?: Contact;
}

export const TASK_TYPES = ['engineering', 'research', 'audit', 'marketing', 'copywriting', 'operations', 'general'] as const;
export type TaskType = typeof TASK_TYPES[number];

// Who does a task. null or 'human_only': a person (most tasks; no spec).
// 'needs_spec': meant for the dev agent, spec not written yet.
// 'ai_ready': specced; the only value the dev agent may claim.
export const AI_READINESS = ['ai_ready', 'needs_spec', 'human_only'] as const;
export type AiReadiness = typeof AI_READINESS[number];

export interface Task {
  reviewer_id?: string | null;
  baseline_start?: string | null;
  baseline_due?: string | null;
  delay_note?: string | null;
  delayed_since?: string | null;
  start_date?: string | null;
  /** The day it was really finished, which a person may correct. Null until it is done, and on tasks done before this was kept. */
  finished_on?: string | null;
  /** The work started from a template it is a step of. */
  template_run_id?: string | null;
  milestone?: boolean;
  fixed_date?: boolean;
  buffer_days?: number;
  id: string;
  project_id: string;
  title: string;
  description: string;
  status: 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  assignee_ids: string[];
  due_date: string | null;
  tags: string[];
  comments: Comment[];
  sort_order?: number;
  /**
   * The task this is a subtask of; null or absent for a top-level task. A
   * subtask is a whole task: its parent finds it in the task list (see
   * lib/subtasks).
   */
  parent_task_id?: string | null;
  task_type?: TaskType | null;
  ai_readiness?: AiReadiness | null;
  acceptance_criteria: AcceptanceCriterion[];
  /** Independent PR review rounds, newest last. Absent outside review flows. */
  reviews?: TaskReview[];
  blocked_by_ids: string[];
  created_by?: string | null;
  project_goal_id?: string | null;
  /**
   * The section it belongs to, in its own project (lib/project-sections). A
   * subtask always has its parent's. One whose section is in Trash keeps
   * the id and reads as having none.
   */
  initiative_id?: string | null;
  source_task_suggestion_id?: string | null;
  completed_at?: string | null;
  /** How it was made, stamped by the database: see TaskCreatedVia. */
  created_via?: TaskCreatedVia;
  /** The API key that made it (api, mcp). */
  created_by_key_id?: string | null;
  /** The key's own reason, in its words ("from Brennan's email"). */
  created_note?: string | null;
  /**
   * A work lease: who is working on it right now and until when. A claim
   * whose claim_expires_at has passed is over (see lib/claims).
   */
  claimed_by?: string | null;
  claimed_at?: string | null;
  claim_expires_at?: string | null;
  /** An incident key: repeats of the same incident are counted on the open task holding it. */
  dedupe_key?: string | null;
  /** How many times the incident behind it happened (1 without repeats). */
  occurrences?: number;
  last_occurred_at?: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * How a task was made: app (a person signed in), api or mcp (an API key: an
 * agent, a script, a scheduled job), system (the server with no one behind
 * it), unknown (before tracking began).
 */
export type TaskCreatedVia = 'app' | 'api' | 'mcp' | 'system' | 'unknown';

/** A change on a task, as task_events records it. */
export type TaskEventKind = 'edit' | 'status' | 'comment' | 'email' | 'meeting' | 'file' | 'subtask' | 'assignee' | 'review';

/**
 * What changed on a task since the signed-in member last opened it, from
 * my_task_updates(): their own changes in the app never count.
 */
export interface TaskUpdate {
  task_id: string;
  /** When they last opened it; null if never. */
  seen_at: string | null;
  total: number;
  kinds: Partial<Record<TaskEventKind, number>>;
  last_at: string;
  /** The person or agent behind the latest change, when known. */
  last_member_id: string | null;
  last_via: 'app' | 'api' | 'mcp' | 'system';
  last_kind: TaskEventKind;
}

/** Where a task came from, as the task panel shows it. */
export interface TaskSource {
  via: TaskCreatedVia;
  created_at: string;
  /** The member it was made as: the person, or the agent or person a key acts for. */
  by: { id: string; name: string; agent: boolean } | null;
  /** The API key that made it, by its name. */
  key: { name: string } | null;
  note: string | null;
  /** The email or meeting it was made from, when the person can open it. */
  email: { message_id: string; thread_id: string; channel: 'email' | 'meeting'; subject: string; from: string | null } | null;
}

/** One record in Trash, as list_trash() returns it. */
export interface TrashItem {
  record_type: string;
  id: string;
  label: string;
  /** Where it lived: its project, task or lead, when it had one. */
  context: string | null;
  project_id: string | null;
  deleted_at: string;
  deleted_by: string | null;
  deleted_by_name: string | null;
  /** What must happen before it can come back; null when nothing blocks it. */
  blocker: string | null;
}

/**
 * A next step that must not be forgotten, on a task, on a project, or on its
 * own. Shared (task or project) reminders are seen by anyone who can see that
 * task or project; standalone ones only by their owner. A task moved to done
 * closes its open reminders (closed_by_task) and reopens them if it moves back.
 */
export interface Reminder {
  id: string;
  title: string;
  notes: string;
  /** Day it is due (yyyy-mm-dd), or null for "no date". */
  remind_on: string | null;
  /** Time of day (HH:MM:SS) on remind_on; null means 8 am. In its owner's time zone. */
  remind_at: string | null;
  /** Whose reminder it is: the person the due bell goes to. */
  owner_id: string;
  project_id: string | null;
  task_id: string | null;
  status: 'open' | 'done';
  completed_at: string | null;
  completed_by: string | null;
  closed_by_task: boolean;
  notified_at: string | null;
  source: 'manual' | 'agent' | 'email';
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * One independent PR review round (written by the reviewer agent through the
 * v1 API). The newest row for a task is its current verdict; head_sha pins
 * the verdict to the exact commit reviewed.
 */
export interface TaskReview {
  id: string;
  task_id?: string;
  round: number;
  verdict: 'approved' | 'changes_requested';
  summary: string | null;
  pr_url: string | null;
  head_sha: string | null;
  reviewer_member_id: string | null;
  created_at: string;
}

export interface AcceptanceCriterion {
  id: string;
  task_id?: string;
  criterion: string;
  satisfied: boolean;
  sort_order?: number;
}

export interface Comment {
  id: string;
  task_id?: string;
  user_id: string;
  text: string;
  created_at: string;
  /** An agent said it is stuck on the task (blocked: true, or a "[BLOCKED]" start). Only ever true on an agent's comment. */
  blocked?: boolean;
}

// ============================================================
// NOTIFICATION PREFERENCES
// ============================================================

export type NotificationCategory =
  | 'task_created'
  | 'task_deleted'
  | 'task_status'
  | 'task_assignments'
  | 'task_updates'
  | 'task_subtasks'
  | 'task_comments'
  | 'project_created'
  | 'project_deleted'
  | 'project_updates'
  | 'project_contacts'
  | 'lead_created'
  | 'lead_deleted'
  | 'lead_status'
  | 'lead_updates'
  | 'lead_interactions'
  | 'lead_proposals'
  | 'lead_contacts'
  | 'lead_conversions'
  | 'contact_created'
  | 'contact_deleted'
  | 'contact_updates'
  | 'team_members'
  | 'portal_updates'
  | 'portal_settings'
  | 'time_entries'
  | 'entity_files'
  | 'api_keys'
  | 'agent_suggestions'
  | 'agent_activity'
  | 'agent_goals'
  | 'agent_autonomous'
  | 'invoice_drafts';

export type NotificationPreferences = Partial<Record<NotificationCategory, boolean>>;

export interface TeamMember {
  id: string;
  auth_user_id?: string | null;
  name: string;
  email: string;
  avatar: string;
  role: 'owner' | 'admin' | 'member' | 'guest' | 'agent';
  /** Display title ("Reviewer", "Developer") shown wherever the member acts. */
  title?: string | null;
  status?: 'active' | 'suspended';
  suspended_at?: string | null;
  /** For a personal agent: the person it works for (it never signs in). */
  delegate_of?: string | null;
  suspended_by?: string | null;
  /** For an agent: when it was paused (reads, heartbeats and telemetry only); null while it works. */
  agent_paused_at?: string | null;
  timezone?: string;
  /** The person (or their first sign-in, from the browser) has set the time zone; false while it is the default (20261127001500). */
  timezone_set?: boolean;
  notification_prefs?: NotificationPreferences;
  email_notifications_enabled?: boolean;
  email_notification_prefs?: NotificationPreferences;
  /** Explicit light/dark choice. null/undefined = follow the OS preference. */
  theme_preference?: 'light' | 'dark' | null;
  /** Multiplier applied to this member's time-entry rate snapshots (1.00 = parity). */
  billing_multiplier?: number;
  /** Agents only: which MCP tools the agent sees (see lib/mcp/profiles). */
  agent_profile?: AgentProfile;
  /** Agents only: what it may do on its own (see lib/agent-rules). Read by those who manage the team. */
  agent_self_assign?: boolean;
  agent_close_policy?: 'close' | 'review';
  agent_create_policy?: 'live' | 'approval';
  agent_escalate_to?: string | null;
  /** Agents only: a group it escalates to instead of one member (any member answers). */
  agent_escalate_to_group?: string | null;
  /**
   * Which projects the member can open, derived by the team directory from
   * their permissions: every project, the ones they are a member of, or none.
   * Lets a picker offer only people who could see the work.
   */
  project_access?: 'all' | 'member' | 'none';
  /** When they joined the workspace. Always on the signed-in member's own entry; others' may leave it out. */
  created_at?: string;
}

export interface FilterState {
  status: string[];
  priority: string[];
  assigneeIds: string[];
  tags: string[];
  search: string;
  /** Only tasks unread by the viewer: new to them, or changed by someone else since they looked. */
  unread?: boolean;
  /** A project's Tasks tab: tasks in these sections (the no-initiative sentinel for none). */
  initiativeIds?: string[];
}

export type ViewMode = 'list' | 'board' | 'calendar' | 'timeline';

/**
 * One thing a person on the team did, from the team activity log. Database
 * triggers write it (agents log to AgentActivity instead). `description` is
 * a sentence composed when it happened, starting with its verb; `metadata`
 * carries ids for links (task_id, lead_id, member_id, ...).
 */
export interface TeamActivity {
  id: string;
  type: string;
  entity_type: string;
  entity_id: string;
  project_id: string | null;
  user_id: string | null;
  description: string;
  metadata: Record<string, unknown>;
  source: 'app' | 'api' | 'mcp' | 'backfill';
  created_at: string;
  updated_at: string;
}

// ============================================================
// TIME ENTRIES
// ============================================================

/**
 * A single worked interval within a time entry. A timer that is paused and
 * later resumed produces multiple segments. The last segment's `end` is null
 * only when the timer is actively running.
 */
export interface TimeSegment {
  start: string;        // ISO datetime
  end: string | null;   // ISO datetime, or null if this segment is still open
}

export interface TimeEntry {
  id: string;
  project_id: string;
  member_id: string;
  start_time: string;       // ISO datetime (denormalized: first segment's start)
  end_time: string | null;  // ISO datetime (denormalized: last segment's end), null while unfinalized
  segments: TimeSegment[];  // Individual worked intervals; sum gives total worked time
  hourly_rate?: number;     // Immutable rate selected from this session's start time
  compensation_rate?: number;
  work_type?: 'client' | 'internal';
  approval_status?: 'draft' | 'pending' | 'approved' | 'rejected';
  submitted_at?: string | null;
  approved_at?: string | null;
  approved_by?: string | null;
  rejection_reason?: string | null;
  description: string;
  task_ids?: string[];  // Tasks this session was spent on (one session can span several)
  instance_id?: string | null;  // The copy of an agent whose timer this is; null: the member itself
  billing_multiplier?: number;  // Snapshot at session start; agent sessions are converted at approval
  billing_converted_at?: string | null;  // Stamped when the agent billing conversion ran (single-shot)
  held?: { by: 'invoice' | 'cancelled' | 'payout'; reason: string } | null;  // Why its time can no longer change (lib/time-entry-lock), as the app's list says
  raw_time_snapshot?: {  // Immutable raw clock data captured before agent billing conversion
    version: number;
    start_time: string;
    end_time: string;
    segments: TimeSegment[];
    worked_ms: number;
    captured_at: string;
  } | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectHourlyRate {
  id: string;
  project_id: string;
  hourly_rate: number;
  effective_at: string;
  created_at: string;
  updated_at: string;
}

export interface InvoiceTimeEntryAllocation {
  id?: string;
  invoice_id?: string;
  line_item_id: string;
  time_entry_id: string;
  /** Worked-hours offset where this billed slice begins within the session. */
  start_offset_hours: number;
  allocated_hours: number;
  allocated_amount: number;
  created_at?: string;
}

// ============================================================
// PROJECT INVOICES
// ============================================================

export const INVOICE_STATUSES = ['draft', 'sent', 'paid', 'overdue', 'cancelled'] as const;
export type InvoiceStatus = typeof INVOICE_STATUSES[number];

export const INVOICE_TYPES = ['hourly', 'fixed', 'recurring'] as const;
export type InvoiceType = typeof INVOICE_TYPES[number];
export const INVOICE_LINE_ITEM_TYPES = ['hourly', 'fixed', 'recurring', 'reimbursement'] as const;
export type InvoiceLineItemType = typeof INVOICE_LINE_ITEM_TYPES[number];

export const RECURRENCE_FREQUENCIES = ['weekly', 'monthly', 'quarterly', 'annual'] as const;
export type RecurrenceFrequency = typeof RECURRENCE_FREQUENCIES[number];

export interface InvoiceLineItem {
  id: string;
  position: number;
  item_type: InvoiceLineItemType;
  amount: number;
  description: string;
  /** Inclusive YYYY-MM-DD; null means single-day (falls on parent invoice date). */
  service_start_date: string | null;
  service_end_date: string | null;
  /** Informational; the actual revenue spread uses service_start/end. */
  recurrence_frequency: RecurrenceFrequency | null;
  /** Set when a retainer produced (or was linked to) this line. Never a split:
   *  this JSON reaches the portal, webhooks and the API. */
  retainer_id?: string | null;
}

export interface ProjectInvoice {
  id: string;
  project_id: string;
  invoice_number: string;
  amount: number;
  status: InvoiceStatus;
  /** Dominant line-item type by amount. Kept for back-compat with filters. */
  invoice_type: InvoiceType;
  line_items: InvoiceLineItem[];
  /** Persisted FIFO result for generated hourly line items. */
  time_allocations?: InvoiceTimeEntryAllocation[];
  /** Money received against it; status follows these (lib/invoice-payments.ts). */
  payments?: InvoicePayment[];
  date: string;
  due_date: string | null;
  paid_date: string | null;
  description: string;
  file_url: string | null;
  file_name: string | null;
  file_size: number | null;
  mime_type: string | null;
  /** True for drafts the retainer job created. */
  auto_generated?: boolean;
  /** The tax rate it was sent with, percent. Null while it is a draft: it follows the project's (lib/invoice-payments.ts invoiceTaxRate). */
  tax_rate?: number | null;
  /** ISO 4217, stamped from the workspace when it was made. Missing before 1.7.0's migration: the workspace currency. */
  currency?: string;
  created_by: string | null;
  /** "Work by task" for this invoice unless the project's invoice options say otherwise. Null on invoices made before it existed (off). */
  show_task_lines?: boolean | null;
  created_at: string;
  updated_at: string;
}

export const INVOICE_PAYMENT_METHODS = ['ach', 'wire', 'check', 'card', 'cash', 'other'] as const;
export type InvoicePaymentMethod = typeof INVOICE_PAYMENT_METHODS[number];

/** Money received against an invoice. The invoice's status follows the sum:
 *  paid once payments reach its amount. "app" = recorded by hand (or by
 *  marking the invoice paid), "api" = recorded by an accounting tool's key. */
export interface InvoicePayment {
  id: string;
  invoice_id: string;
  amount: number;
  /** YYYY-MM-DD */
  paid_date: string;
  method: InvoicePaymentMethod | null;
  reference: string | null;
  external_id: string | null;
  recorded_via: 'app' | 'api';
  api_key_id: string | null;
  /** Name of the key that recorded it (project_invoice_payments only). */
  api_key_name?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================
// PROJECT RETAINERS
// ============================================================

export const RETAINER_BILLING_TIMINGS = ['advance', 'arrears'] as const;
export type RetainerBillingTiming = typeof RETAINER_BILLING_TIMINGS[number];
export type RetainerStatus = 'active' | 'paused';

export interface ProjectRetainer {
  id: string;
  project_id: string;
  name: string;
  billing_timing: RetainerBillingTiming;
  start_date: string;
  end_date: string | null;
  status: RetainerStatus;
  lead_days: number;
  /** ISO 4217, stamped from the workspace when it was made. Missing before 1.7.0's migration: the workspace currency. */
  currency?: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectRetainerAmount {
  id: string;
  retainer_id: string;
  amount: number;
  effective_date: string;
}

/** Compensation data: only loaded for compensation.manage holders. */
export interface ProjectRetainerShare {
  id: string;
  retainer_id: string;
  member_id: string;
  percent: number;
  effective_from: string;
  effective_to: string | null;
}

export interface ProjectRetainerPeriod {
  id: string;
  retainer_id: string;
  period_start: string;
  period_end: string;
  status: 'invoiced' | 'skipped';
  invoice_id: string | null;
  line_item_id: string | null;
}

/** A period the invoice form can add as a ready line. */
/**
 * When a project's unbilled hours get drafted (autonomous invoice drafting).
 * manual: as before, by hand. The rest draft on their own, never send.
 */
export type HoursTrigger = 'manual' | 'days_of_month' | 'every_weeks' | 'reaches_amount' | 'fixed_blocks';
export type HoursCapMode = 'none' | 'amount' | 'hours';

/** project_billing_plans: payment terms and hourly drafting, one per project. */
export interface ProjectBillingPlan {
  project_id: string;
  payment_terms_days: number;
  hours_trigger: HoursTrigger;
  /** 1-31; 31 means the month's last day. */
  days_of_month: number[];
  every_weeks: number;
  weeks_anchor: string | null;
  trigger_amount: number | null;
  cap_mode: HoursCapMode;
  cap_value: number | null;
  min_amount: number;
  combine_with_retainer: boolean;
  paused: boolean;
  starts_on: string | null;
  ends_on: string | null;
  /** ISO 4217, stamped from the workspace when the plan was made. Missing before 1.7.0's migration. */
  currency?: string;
}

/** project_billing_runs: what one scheduled or amount run did. */
export interface ProjectBillingRun {
  id: string;
  project_id: string;
  run_key: string;
  run_date: string;
  outcome: 'drafted' | 'merged' | 'nothing_due' | 'below_minimum' | 'failed';
  invoice_id: string | null;
  hours: number | null;
  amount: number | null;
  pending_hours: number;
  pending_amount: number;
  detail: string | null;
  created_at: string;
}

export interface BillingForecastLine {
  kind: 'retainer' | 'hours';
  label: string;
  amount: number;
  /** Hours "so far" and estimates; fixed amounts are exact. */
  estimated: boolean;
  note: string | null;
}

/** One invoice the billing forecast expects (or one already drafted for that date). */
export interface BillingForecastItem {
  date: string;
  /** The invoice or schedule currency. Older databases omit this field. */
  currency?: string;
  /** "retainer", "hours" or "retainer,hours" (combined on one invoice). */
  sources: string;
  status: 'upcoming' | 'paused' | 'skipped' | 'nothing_due' | 'below_minimum' | 'failed' | ProjectInvoice['status'];
  invoice_id: string | null;
  invoice_number: string | null;
  exact: number;
  estimated: number;
  lines: BillingForecastLine[];
  /** Set on the all-projects calendar. */
  project_id?: string;
  project_name?: string;
}

export interface RetainerDuePeriod {
  retainer_id: string;
  retainer_name: string;
  billing_timing: RetainerBillingTiming;
  period_start: string;
  period_end: string;
  bill_date: string;
  amount: number;
  full_amount: number;
  prorated: boolean;
  description: string;
  skipped: boolean;
}

/** The split frozen onto one invoice line. Compensation data. */
export interface InvoiceLineShare {
  id?: string;
  invoice_id?: string;
  line_item_id: string;
  member_id: string;
  percent: number;
}

/** What a member earned from a paid, split invoice line. */
export interface TeamMemberShareEarning {
  id: string;
  member_id: string;
  project_id: string | null;
  retainer_id: string | null;
  invoice_id: string | null;
  line_item_id: string;
  invoice_number: string;
  description: string;
  percent: number;
  basis_amount: number;
  amount: number;
  earned_date: string;
  voided_at: string | null;
  reversed_at: string | null;
  created_at: string;
}

// ============================================================
// CLIENT PORTAL
// ============================================================

export type PortalSectionKey = 'show_progress' | 'show_hours' | 'show_updates' | 'show_files' | 'show_credentials' | 'show_invoices';

export const DEFAULT_SECTION_ORDER: PortalSectionKey[] = [
  'show_progress', 'show_hours', 'show_updates', 'show_files', 'show_credentials', 'show_invoices',
];

export const PORTAL_SECTION_LABELS: Record<PortalSectionKey, string> = {
  show_progress: 'Progress',
  show_hours: 'Hours',
  show_updates: 'Updates',
  show_files: 'Files',
  show_credentials: 'Credentials',
  show_invoices: 'Invoices',
};

export interface PortalSettings {
  id: string;
  project_id: string;
  enabled: boolean;
  token: string;
  pin: string | null;
  welcome_message: string;
  logo_url: string;
  accent_color: string;
  show_progress: boolean;
  show_files: boolean;
  show_hours: boolean;
  show_updates: boolean;
  show_credentials: boolean;
  show_invoices: boolean;
  section_order: PortalSectionKey[];
  notification_thresholds: number[];
  alert_mode: AlertMode;
  dollar_interval: number | null;
  require_alert_approval: boolean;
  rearm_thresholds_on_budget_change: boolean;
  created_at: string;
  updated_at: string;
}

export const ALERT_MODES = ['percentage', 'dollar_interval', 'none'] as const;
export type AlertMode = typeof ALERT_MODES[number];

export const CLIENT_COMM_TYPES = [
  'portal_welcome',
  'project_summary',
  'invoice',
  'budget_threshold',
  'dollar_interval',
  'budget_extended',
] as const;
export type ClientCommType = typeof CLIENT_COMM_TYPES[number];

export const CLIENT_COMM_STATUSES = ['pending', 'sent', 'failed', 'dismissed'] as const;
export type ClientCommStatus = typeof CLIENT_COMM_STATUSES[number];

export interface ClientCommRecipients {
  to: string[];
  cc: string[];
  bcc: string[];
}

export interface ClientCommunication {
  id: string;
  project_id: string;
  contact_id: string;
  notification_type: ClientCommType;
  status: ClientCommStatus;
  subject: string | null;
  rendered_html: string | null;
  slot_overrides: Record<string, string>;
  metadata: Record<string, any>;
  recipients: ClientCommRecipients;
  triggered_by: string | null;
  sent_at: string | null;
  dismissed_at: string | null;
  created_at: string;
  contact?: { id: string; name: string; email: string };
}

export interface ProjectBudgetHistoryEntry {
  id: string;
  project_id: string;
  old_type: 'hours' | 'amount' | null;
  new_type: 'hours' | 'amount' | null;
  old_value: number | null;
  new_value: number | null;
  changed_by: string | null;
  created_at: string;
}

export const PORTAL_UPDATE_TYPES = ['general', 'milestone', 'deliverable', 'note'] as const;
export type PortalUpdateType = typeof PORTAL_UPDATE_TYPES[number];

export interface PortalUpdate {
  id: string;
  project_id: string;
  title: string;
  content: string;
  update_type: PortalUpdateType;
  author_id: string | null;
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

export interface PortalUpdateAttachment {
  id: string;
  update_id: string;
  name: string;
  file_url: string;
  file_size: number;
  mime_type: string;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================
// PORTAL ANALYTICS
// ============================================================

export const PORTAL_EVENT_TYPES = [
  'portal_view',
  'pin_attempt',
  'section_view',
  'file_preview',
  'file_download',
  'invoice_view',
  'invoice_pdf_download',
  'credential_submit',
  'heartbeat',
] as const;
export type PortalEventType = typeof PORTAL_EVENT_TYPES[number];

/** Client-reported context attached to the first event of a session. Trusted
 *  for display only; never used for authorization. */
export interface PortalEventClientContext {
  timezone?: string | null;
  language?: string | null;
  screen_width?: number | null;
  screen_height?: number | null;
  viewport_width?: number | null;
  viewport_height?: number | null;
  connection_type?: string | null;
  color_scheme?: 'light' | 'dark' | null;
  reduced_motion?: boolean | null;
}

export interface PortalEvent {
  id: string;
  portal_settings_id: string;
  project_id: string;
  session_id: string;
  event_type: PortalEventType;
  ip_address: string | null;
  ip_hash: string | null;
  user_agent: string | null;
  referrer: string | null;
  device_type: 'mobile' | 'tablet' | 'desktop' | null;
  browser: string | null;
  os: string | null;
  accept_language: string | null;
  timezone: string | null;
  language: string | null;
  screen_width: number | null;
  screen_height: number | null;
  viewport_width: number | null;
  viewport_height: number | null;
  connection_type: string | null;
  color_scheme: string | null;
  reduced_motion: boolean | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface PortalSessionSummary {
  session_id: string;
  portal_settings_id: string;
  project_id: string;
  started_at: string;
  last_seen_at: string;
  duration_seconds: number;
  event_count: number;
  views: number;
  files_downloaded: number;
  files_previewed: number;
  invoices_viewed: number;
  invoice_pdfs_downloaded: number;
  sections_viewed: number;
  credentials_submitted: number;
  pin_failures: number;
  had_failed_pin: boolean;
  ip_address: string | null;
  ip_hash: string | null;
  user_agent: string | null;
  referrer: string | null;
  device_type: string | null;
  browser: string | null;
  os: string | null;
  accept_language: string | null;
  timezone: string | null;
  language: string | null;
  screen_width: number | null;
  screen_height: number | null;
  viewport_width: number | null;
  viewport_height: number | null;
  connection_type: string | null;
  color_scheme: string | null;
  reduced_motion: boolean | null;
}

/** Aggregated analytics payload returned to the admin dashboard. */
export interface PortalAnalyticsResponse {
  range_days: number;
  totals: {
    total_events: number;
    total_sessions: number;
    unique_ip_hashes: number;
    last_seen_at: string | null;
    avg_duration_seconds: number;
    total_pin_failures: number;
  };
  views_by_day: { date: string; views: number; sessions: number }[];
  sessions: PortalSessionSummary[];
  top_sections: { section: string; views: number }[];
  top_files: { file_id: string; name: string | null; mime_type: string | null; previews: number; downloads: number }[];
  top_invoices: { invoice_id: string; invoice_number: string | null; amount: number | null; views: number; pdf_downloads: number }[];
  pin_failures: {
    created_at: string;
    ip_address: string | null;
    ip_hash: string | null;
    user_agent: string | null;
    country_hint: string | null;
  }[];
}

// ============================================================
// ENTITY FILES (polymorphic attachments)
// ============================================================

export type EntityFileType = 'lead' | 'project' | 'contact';
export type EntityFileVisibility = 'internal' | 'external';

export interface EntityFile {
  id: string;
  entity_type: EntityFileType;
  entity_id: string;
  name: string;
  file_url: string;
  file_size: number;
  mime_type: string;
  visibility: EntityFileVisibility;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================
// NOTIFICATIONS
// ============================================================

export type NotificationEntityType = 'task' | 'project' | 'lead' | 'comment' | 'member' | 'contact' | 'suggestion' | 'goal' | 'question' | 'invoice' | 'reminder' | 'webhook' | 'schedule' | 'ai_server' | 'time_entry' | 'billing_plan' | 'template_run' | 'late_steps' | 'unanswered_steps';

export interface Notification {
  id: string;
  user_id: string;
  title: string;
  message: string | null;
  link: string | null;
  is_read: boolean;
  entity_type: NotificationEntityType | null;
  entity_id: string | null;
  created_at: string;
  /** What kind of notice (question_asked, invoice_drafts, task_comments...); missing before 20261127000700. */
  category?: string | null;
  /** The project it hangs on, when known. */
  project_id?: string | null;
  /** Who caused it, when known. */
  actor_id?: string | null;
  /** Marked done: hidden from Updates. Done implies read. */
  done_at?: string | null;
}

// ============================================================
// API KEYS
// ============================================================

export interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  /** connection: the key behind a connected AI tool (never listed, edited or rotated as a key). */
  permissions: 'full' | 'read_only' | 'scoped' | 'connection';
  scopes?: string[];
  expires_at?: string | null;
  disabled_at?: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
  team_member_id: string | null;
  created_at: string;
  updated_at: string;
  /** The key this one replaced by rotation; read for Settings only (left out on a database before it). */
  rotated_from?: string | null;
  /** When it was paused and by whom (20261127000600); read by the key routes, left out before that migration. */
  paused_at?: string | null;
  paused_by?: string | null;
  /** Where it stands (lib/api-key-state.ts), on the key routes' answers. */
  state?: 'active' | 'paused' | 'expired' | 'revoked';
}

export interface RolePermission {
  role: 'admin' | 'member' | 'guest' | 'agent';
  permission_key: string;
  access_channel: 'app' | 'api';
  created_at: string;
  updated_at: string;
}

// ============================================================
// WEBHOOKS (generic outbound platform)
// ============================================================

/** Invoice events: these alone also need Client invoicing (billing) on. */
export const INVOICE_WEBHOOK_EVENT_TYPES = [
  'invoice.paid', 'invoice.updated', 'invoice.deleted', 'invoice.payment_recorded', 'invoice.payment_removed',
] as const;

/** Work events: what wakes an agent harness. Need only the Webhooks module. */
export const WORK_WEBHOOK_EVENT_TYPES = [
  'task.created', 'task.updated', 'task.deleted', 'comment.created',
  'question.asked', 'question.answered', 'question.cancelled', 'question.expired',
  'suggestion.created', 'suggestion.decided', 'review.submitted',
  'run.started', 'run.updated', 'run.finished', 'agent.offline', 'agent.online',
  'agent.paused', 'agent.resumed', 'budget.exceeded',
  'template.run', 'template.run_changed', 'task.delay_recorded',
] as const;

/**
 * Project section events: a section made, changed or moved to Trash, and its
 * log entries added or changed. Need only the Webhooks module. Opt in: never
 * a new endpoint's default.
 */
export const PROJECT_SECTION_WEBHOOK_EVENT_TYPES = [
  'initiative.created', 'initiative.updated', 'initiative.deleted',
  'initiative_entry.created', 'initiative_entry.updated',
] as const;

/**
 * Every agent event as it is recorded (agent_activities), for piping to a
 * data system. Opt in only: never a default, because the fleet's telemetry
 * alone is many events an hour. Filter by agent (member_id) and by type
 * (agent_event_types).
 */
export const AGENT_EVENT_WEBHOOK_EVENT_TYPES = ['agent_event.created'] as const;

/**
 * A chat message for a person's own assistant (the chat switchboard): ids
 * only (the message, its person, the thread so far, where to read and
 * answer it), never chat text. Opt in only, and only on an endpoint whose
 * member filter is a personal agent.
 */
export const ASSISTANT_WEBHOOK_EVENT_TYPES = ['assistant.message'] as const;

/**
 * A chat message for an agent, personal or company (the two bots): ids only
 * (the message, its connection kind, channel, thread, whether it is a
 * request or context, the sender, where to read and answer it), never chat
 * text. Opt in only, and only on an endpoint filtered to an agent or scoped
 * to an assistant setup. assistant.message is its deprecated alias for
 * personal assistants.
 */
export const CHAT_WEBHOOK_EVENT_TYPES = ['chat.message'] as const;

export const WEBHOOK_EVENT_TYPES = [...WORK_WEBHOOK_EVENT_TYPES, ...PROJECT_SECTION_WEBHOOK_EVENT_TYPES, ...AGENT_EVENT_WEBHOOK_EVENT_TYPES, ...ASSISTANT_WEBHOOK_EVENT_TYPES, ...CHAT_WEBHOOK_EVENT_TYPES, ...INVOICE_WEBHOOK_EVENT_TYPES] as const;
export type WebhookEventType = typeof WEBHOOK_EVENT_TYPES[number];

export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'delivering', 'succeeded', 'failed'] as const;
export type WebhookDeliveryStatus = typeof WEBHOOK_DELIVERY_STATUSES[number];

/** Attempts before a delivery stays failed (max_attempts in claim/complete_webhook_delivery). */
export const WEBHOOK_MAX_ATTEMPTS = 8;

export const WEBHOOK_AMOUNT_BASES = ['gross', 'net'] as const;
export type WebhookAmountBasis = typeof WEBHOOK_AMOUNT_BASES[number];

export interface WebhookEndpoint {
  id: string;
  name: string;
  url: string;
  /** Signing secret (whsec_...). Stored retrievably: needed to configure the receiver. */
  secret: string;
  events: string[];
  is_active: boolean;
  description: string;
  /** Which amounts this endpoint receives: billed (gross) or after revenue splits (net). */
  amount_basis: WebhookAmountBasis;
  /** Only events on these projects; null for every project. */
  project_ids: string[] | null;
  /** Only events that concern this member (pm.webhook_event_members); null for everyone. */
  member_id: string | null;
  /** agent_event.created only for these agent event types; null (or absent before 20261124001200) for every type. */
  agent_event_types?: string[] | null;
  /** Only events that concern a personal agent this assistant setup made, assistant.message included; null (or absent before 20261125000900) for none. Never with member_id. */
  assistant_setup_id?: string | null;
  created_by: string | null;
  last_delivery_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookDelivery {
  id: string;
  webhook_event_id: string;
  endpoint_id: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  last_attempt_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  last_response: string | null;
  delivered_at: string | null;
  /** When a pending delivery is next tried; pushed out after each failed attempt. */
  next_attempt_at: string;
  /** Set while a dispatcher run holds the delivery. */
  attempt_token: string | null;
  lease_expires_at: string | null;
  created_at: string;
  updated_at: string;
  /** Joined from webhook_events for display. */
  webhook_events?: { event_id: string; event_type: string; created_at: string } | null;
}

export interface TeamMemberPermission {
  member_id: string;
  permission_key: string;
  access_channel: 'app' | 'api';
  effect: 'allow' | 'deny';
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TeamMemberHourlyRate {
  id: string;
  member_id: string;
  hourly_rate: number;
  effective_at: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TeamMemberEarningAdjustment {
  id: string;
  member_id: string;
  adjustment_type: 'bonus' | 'deduction';
  amount: number;
  effective_date: string;
  project_id: string | null;
  description: string;
  created_by: string | null;
  voided_at: string | null;
  voided_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TeamMemberPayout {
  id: string;
  member_id: string;
  payment_date: string;
  amount: number;
  payment_method: string;
  reference: string;
  notes: string;
  created_by: string | null;
  voided_at: string | null;
  voided_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TeamMemberPayoutAllocation {
  id: string;
  payout_id: string;
  time_entry_id: string | null;
  adjustment_id: string | null;
  share_earning_id?: string | null;
  allocated_amount: number;
  created_at: string;
}

export interface EmployeeEarningsData {
  entries: TimeEntry[];
  rates: TeamMemberHourlyRate[];
  adjustments: TeamMemberEarningAdjustment[];
  payouts: TeamMemberPayout[];
  allocations: TeamMemberPayoutAllocation[];
  /** Revenue-split earnings, voided ones excluded. Absent on older payloads. */
  shareEarnings?: TeamMemberShareEarning[];
}

// ============================================================
// PROJECT GOALS
// ============================================================

export interface ProjectGoal {
  id: string;
  project_id: string;
  title: string;
  description: string;
  target_date: string | null;
  status: 'active' | 'achieved' | 'paused' | 'abandoned';
  created_by: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================
// PROJECT_SECTIONS (a body of work inside a project; lib/project-sections.ts)
// ============================================================

export const PROJECT_SECTION_STATUSES = ['planned', 'active', 'paused', 'done'] as const;
export type ProjectSectionStatus = typeof PROJECT_SECTION_STATUSES[number];

/** How an active section is going; null for any other status. */
export const PROJECT_SECTION_HEALTHS = ['on_track', 'at_risk', 'blocked'] as const;
export type ProjectSectionHealth = typeof PROJECT_SECTION_HEALTHS[number];

/** What a log entry records: news, a decision made, an issue (open or resolved), or a note. */
export const PROJECT_SECTION_ENTRY_KINDS = ['update', 'decision', 'issue', 'note'] as const;
export type ProjectSectionEntryKind = typeof PROJECT_SECTION_ENTRY_KINDS[number];

export const PROJECT_SECTION_ENTRY_STATUSES = ['open', 'resolved'] as const;
export type ProjectSectionEntryStatus = typeof PROJECT_SECTION_ENTRY_STATUSES[number];

/** A row of pm.initiatives, as the server answers it (Trash columns left out). */
export interface ProjectSection {
  id: string;
  project_id: string;
  name: string;
  /** What it is for (the screens may label it "Goal"; a project goal is a different thing). */
  description: string;
  owner_member_id: string | null;
  owner_group_id: string | null;
  status: ProjectSectionStatus;
  health: ProjectSectionHealth | null;
  /** Calendar dates, YYYY-MM-DD. */
  start_date: string | null;
  target_date: string | null;
  sort_order: number;
  created_by: string | null;
  principal_id?: string | null;
  created_at: string;
  updated_at: string;
}

/** A row of pm.initiative_entries: one dated entry in a section's log. */
export interface ProjectSectionEntry {
  id: string;
  initiative_id: string;
  project_id: string;
  kind: ProjectSectionEntryKind;
  title: string;
  body: string;
  task_id: string | null;
  /** Issues only: open or resolved. Null for every other kind. */
  status: ProjectSectionEntryStatus | null;
  resolved_at: string | null;
  resolved_by: string | null;
  created_by: string | null;
  principal_id?: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================
// TASK SUGGESTIONS
// ============================================================

export interface TaskSuggestion {
  id: string;
  project_id: string;
  /** The goal it serves; null for one an agent sent in place of a task (its rules need approval). */
  goal_id: string | null;
  proposed_by: string;
  assigned_to: string | null;
  title: string;
  description: string;
  reasoning: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  effort_estimate: 'small' | 'medium' | 'large' | null;
  task_type?: TaskType | null;
  status: 'pending' | 'needs_info' | 'approved' | 'rejected' | 'declined';
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  info_request: string | null;
  converted_task_id: string | null;
  metadata: Record<string, any>;
  created_at: string;
  updated_at: string;
  /** Shared bundle key; members stay atomic, approval composes one task. */
  bundle_key?: string | null;
}

// ============================================================
// AGENT ACTIVITY
// ============================================================

export interface AgentActivity {
  id: string;
  /**
   * The acting agent. The table also holds fleet host alerts with no agent
   * (attention.message, kind host_alert); those are telemetry, which narrative
   * reads exclude, and every read that can return them filters them out or
   * types them separately.
   */
  agent_id: string;
  project_id: string | null;
  /**
   * Legacy vocabulary plus the typed event contract; the union is open as
   * `string` on the typed side because the vocabulary's single owner is
   * src/lib/agent-events.ts, and restating its members here would be a
   * second copy waiting to drift.
   */
  activity_type: 'suggestion_created' | 'task_started' | 'task_completed' | 'task_failed' | 'research_started' | 'research_completed' | 'suggestion_reviewed' | 'comment_added' | 'status_changed' | 'agent_spawned' | 'agent_completed' | 'agent_failed' | 'heartbeat' | 'system_check' | 'custom' | (string & {});
  title: string;
  description: string;
  reference_type: string | null;
  reference_id: string | null;
  metadata: Record<string, any>;
  /** Idempotency key for host telemetry records (agent-telemetry-ingest.ts); null otherwise. */
  source_key?: string | null;
  /** Labels the agent or its harness set (agent-events.ts AGENT_LABEL_PATTERN); empty or absent when none. */
  labels?: string[];
  created_at: string;
}

/** A fleet host alert: the one activity row with no agent (attention.message, kind host_alert). */
export type FleetAgentActivity = Omit<AgentActivity, 'agent_id'> & { agent_id: null };

// ============================================================
// API AUDIT LOG
// ============================================================

export interface ApiAuditEntry {
  id: string;
  timestamp: string;
  method: string;
  endpoint: string;
  entity_type: string | null;
  entity_id: string | null;
  api_key_id: string | null;
  team_member_id: string | null;
  request_body: Record<string, any> | null;
  before_snapshot: Record<string, any> | null;
  after_snapshot: Record<string, any> | null;
  status_code: number;
  error: string | null;
}

// ============================================================
// PROJECT CONTEXT
// ============================================================

export const PROJECT_CONTEXT_CATEGORIES = ['business_context', 'lesson_learned', 'technical_decision', 'constraint', 'existing_work'] as const;
export type ProjectContextCategory = typeof PROJECT_CONTEXT_CATEGORIES[number];

export const PROJECT_CONTEXT_SOURCES = ['human', 'agent', 'scan'] as const;
export type ProjectContextSource = typeof PROJECT_CONTEXT_SOURCES[number];

export interface ProjectContext {
  id: string;
  project_id: string;
  category: ProjectContextCategory;
  content: string;
  source: ProjectContextSource;
  file_path: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PortalData {
  project: {
    name: string;
    color: string;
    description: string;
    start_date: string | null;
    due_date: string | null;
    status: string | null;
  };
  settings: {
    welcome_message: string;
    logo_url: string;
    accent_color: string;
    show_progress: boolean;
    show_files: boolean;
    show_hours: boolean;
    show_updates: boolean;
    show_credentials: boolean;
    show_invoices: boolean;
    section_order: PortalSectionKey[];
  };
  progress: {
    percent: number | null;
    days_remaining: number | null;
    is_overdue: boolean;
  };
  files: {
    id: string;
    name: string;
    file_url: string;
    file_size: number;
    mime_type: string;
  }[];
  hours: {
    total_hours: number;
    /** Approved client hours no invoice carries yet; null where the client does not see hours or they are not billed. The amount is null when invoices are hidden. */
    not_invoiced: { hours: number; amount: number | null } | null;
    entries: {
      id: string;
      start_time: string;
      end_time: string;
      hours: number;
      // Seconds of pause time within [start_time, end_time]. Always 0 for
      // single-segment entries; populated when pause/resume was used so the
      // client can reconcile the visible span against the worked hours.
      paused_seconds: number;
      // Individual worked intervals. Always length >= 1. For single-segment
      // entries there's one segment spanning start_time → end_time. For
      // multi-segment entries the frontend renders a per-session breakdown
      // with pause labels between segments. Portal only returns completed
      // entries, so every segment has a non-null end.
      segments: { start: string; end: string }[];
      description: string;
      member_name: string;
      // FIFO payment status against paid hourly line items. Null when the
      // project isn't hourly or has no rate set; the portal only renders
      // the badge on hourly projects.
      payment_status: 'paid' | 'partial' | 'invoiced' | 'not_invoiced' | null;
    }[];
  };
  updates: {
    id: string;
    title: string;
    content: string;
    update_type: PortalUpdateType;
    author_name: string;
    pinned: boolean;
    created_at: string;
    attachments: { id: string; name: string; file_url: string; file_size: number; mime_type: string }[];
  }[];
  /** What the client owes, in the workspace currency, and how many invoices in another one it leaves out. Null when invoices are hidden. */
  balance: { unpaid: number; overdue: number; excluded: number } | null;
  /** Sent invoices only: never a draft or a cancelled one. */
  invoices: {
    id: string;
    invoice_number: string;
    /** What the invoice comes to and what is left to pay, tax included. */
    total: number;
    owed: number;
    status: string;
    /** ISO 4217; null on rows stored before invoices had one (the workspace currency). */
    currency?: string | null;
    date: string;
    due_date: string | null;
    paid_date: string | null;
    file_url: string | null;
    file_name: string | null;
    file_size: number | null;
    mime_type: string | null;
  }[];
  /** Server-built PDF data for each visible invoice, keyed by invoice id.
   *  Empty when invoices aren't shown. Lets the portal preview the same
   *  invoice PDF the admin sees, without requiring AppProvider/useApp(). */
  invoice_pdfs: Record<string, InvoicePdfData>;
  invoice_pdf_errors?: Record<string, string>;
  credentials_submitted_count: number;
  credentials_submitted: {
    id: string;
    label: string;
    category: CredentialCategory;
    created_at: string;
    updated_at: string;
  }[];
}

// ============================================================
// PROJECT CREDENTIALS
// ============================================================

// Each category has its own input fields (see lib/credential-fields.ts).
// Anything that is just username+password+url belongs under 'login'.
export const CREDENTIAL_CATEGORIES = [
  'login', 'api_key', 'ssh_key', 'database', 'credit_card', 'ach',
] as const;
export type CredentialCategory = typeof CREDENTIAL_CATEGORIES[number];

export interface ProjectCredential {
  id: string;
  project_id: string;
  label: string;
  category: CredentialCategory;
  encrypted_data: string;
  iv: string;
  submitted_by_client: boolean;
  submitted_by_name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** Metadata-only view (no encrypted fields) — used in store and list views. */
export interface ProjectCredentialListItem {
  id: string;
  project_id: string;
  label: string;
  category: CredentialCategory;
  submitted_by_client: boolean;
  submitted_by_name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  shared_member_ids?: string[];
}

/**
 * The decrypted payload returned by the reveal endpoint. Keys vary by
 * category (see lib/credential-fields.ts); legacy rows hold
 * username/password/url/notes.
 */
export type CredentialPayload = Record<string, string>;
