'use client';

import { wouldBlockItself } from '@/lib/project-scheduling';
import { clientUuid } from '@/lib/client-uuid';
import React, { createContext, useContext, useState, useEffect, useMemo, useRef, ReactNode, type SetStateAction } from 'react';
import { sendJson } from '@/lib/send-json';
import { AiReadiness, Project, Task, TeamMember, FilterState, ViewMode, AcceptanceCriterion, Comment, Contact, ContactEmail, ContactEmailDraft, ProjectContact, Lead, LeadInteraction, LeadProposal, LeadField, LeadContact, TeamActivity, PortalSettings, PortalUpdate, PortalUpdateAttachment, EntityFile, EntityFileType, ApiKey, NotificationCategory, ProjectGoal, TaskSuggestion, AgentActivity, TimeEntry, ProjectCredentialListItem, CredentialPayload, CredentialCategory, ProjectInvoice, InvoicePaymentMethod, BusinessSettings, EmployeeEarningsData, Reminder, TaskUpdate, TrashItem, DEFAULT_SECTION_ORDER } from './types';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { generatePortalSlug } from '@/lib/portal-slug';
import { cleanContactEmailDrafts, writeContactEmails } from '@/lib/contact-emails';
import {
  demoTeam, demoContacts, demoContactEmails, demoProjects, demoProjectContacts, demoTasks,
  demoLeads, demoLeadInteractions, demoLeadProposals, demoLeadFields,
  demoLeadContacts, demoActivities,
  demoPortalSettings, demoPortalUpdates, demoPortalUpdateAttachments, demoEntityFiles, demoTimeEntries, demoPayrollData,
  demoProjectGoals, demoTaskSuggestions, demoAgentActivity, demoProjectInvoices, demoReminders,
  demoProjectSections, demoProjectSectionTemplateRuns,
} from '@/lib/demo-data';
import { demoTemplateAt, demoTemplateNow } from '@/lib/template-demo';
import {
  fetchTasks,
  fetchTaskComments,
  insertTask,
  patchTask,
  removeTask,
  reorderTasks as reorderTasksQuery,
  insertAcceptanceCriterion,
  patchAcceptanceCriterion,
  removeAcceptanceCriterion,
  patchComment,
  removeComment,
  fetchTeamMembers,
  insertTeamMember,
  fetchContacts,
  fetchContactEmails,
  insertContact,
  patchContact,
  removeContact,
  fetchAllProjectContacts,
  addProjectContact as addProjectContactQuery,
  updateProjectContact as updateProjectContactQuery,
  removeProjectContact as removeProjectContactQuery,
  fetchLeads,
  insertLead,
  patchLead,
  removeLead,
  convertLead as convertLeadQuery,
  fetchLeadInteractions,
  insertLeadInteraction,
  patchLeadInteraction,
  removeLeadInteraction,
  fetchLeadProposals,
  insertLeadProposal,
  patchLeadProposal,
  removeLeadProposal,
  fetchLeadFields,
  upsertLeadField,
  removeLeadField as removeLeadFieldQuery,
  fetchAllLeadContacts,
  addLeadContact as addLeadContactQuery,
  updateLeadContact as updateLeadContactQuery,
  removeLeadContact as removeLeadContactQuery,
  fetchActivities,
  fetchAllPortalSettings,
  upsertPortalSettings as upsertPortalSettingsQuery,
  updatePortalSlug as updatePortalSlugQuery,

  fetchAllPortalUpdates,
  insertPortalUpdate as insertPortalUpdateQuery,
  patchPortalUpdate as patchPortalUpdateQuery,
  removePortalUpdate as removePortalUpdateQuery,
  fetchAllPortalUpdateAttachments,
  insertPortalUpdateAttachments as insertPortalUpdateAttachmentsQuery,
  removePortalUpdateAttachment as removePortalUpdateAttachmentQuery,
  fetchAllEntityFiles,
  insertEntityFile as insertEntityFileQuery,
  renameEntityFile as renameEntityFileQuery,
  replaceEntityFileContent as replaceEntityFileContentQuery,
  removeEntityFile as removeEntityFileQuery,
  updateEntityFileVisibility as updateEntityFileVisibilityQuery,
  fetchApiKeys,
  fetchGoals,
  fetchReminders,
  fetchMyTaskViews,
  fetchMyTaskUpdates,
  markTaskSeenQuery,
  markTasksSeenQuery,
  insertReminder as insertReminderQuery,
  patchReminder as patchReminderQuery,
  deleteReminder as deleteReminderQuery,
  fetchTrash,
  type ReminderFields,
  insertGoal as insertGoalQuery,
  patchGoal as patchGoalQuery,
  archiveGoal as archiveGoalQuery,
  fetchTaskSuggestions,
  approveTaskSuggestionBundle as approveTaskSuggestionBundleQuery,
  rejectTaskSuggestion as rejectTaskSuggestionQuery,
  requestInfoTaskSuggestion as requestInfoTaskSuggestionQuery,
  patchTaskSuggestion as patchTaskSuggestionQuery,
  fetchAgentActivity,
  fetchAllProjectInvoices,
  insertProjectInvoice as insertProjectInvoiceQuery,
  patchProjectInvoice as patchProjectInvoiceQuery,
  removeProjectInvoice as removeProjectInvoiceQuery,
  fetchProjectInvoice as fetchProjectInvoiceQuery,
  recordInvoicePayment as recordInvoicePaymentQuery,
  removeInvoicePayment as removeInvoicePaymentQuery,
  fetchBusinessSettings,
  patchBusinessSettings as patchBusinessSettingsQuery,
} from '@/lib/supabase/queries';
import { toast } from '@/components/ui/Toast';
import { sayRunChange } from '@/components/templates/run/run-toast';
import { subtasksByParent } from '@/lib/subtasks';
import { taskUnreadFor } from '@/lib/task-unread';
import { isTelemetryEvent } from '@/lib/agent-events';
import { agentReadScopes, reduceAgentRows, type AgentReadScope } from '@/lib/agent-read-scope';
import { AGENT_TURNS_CACHE_TABLE } from '@/lib/agent-runs';
import { clearReads, invalidateAllReads, invalidateTables, loadRead, peekRead, useRead } from '@/lib/query-cache';
import { projectSectionNamesRead, projectsModeRead, workspaceDaysRead } from '@/lib/reads';
import { taskPlace } from '@/lib/project-sections';
import { projectDays } from '@/lib/working-days';
import { MONDAY_TO_FRIDAY } from '@/lib/work-calendar';
import { homeOnlyProject, homeOnlyScope, type ProjectsModeView } from '@/lib/home-project';
import { companyReportIssue } from '@/lib/finance/finance-views';
import { earningsSource, memberEarnings, payrollRead } from '@/lib/finance/payroll-read';
import { DEFAULT_ITEM_COLOR } from '@/lib/brand';
import { findStalePausedEntries } from '@/lib/time-entry-utils';
import { entryHold } from '@/lib/time-entry-lock';
import { profileTimeZone } from '@/lib/time-zone';
import { refreshedTime } from '@/lib/time-writes';
import { useTimeTracking, type TimeTracking } from '@/lib/use-time-tracking';
import { PortalAttachmentError } from './portal-update-error';
import { hasPermission, canOpenInbox, canReadTasks, isModuleEnabled } from '@/lib/access-control';
import { loadRetainerFinanceInputs } from '@/lib/finance/use-retainer-finance';
import { rollbackScope } from '@/lib/optimistic';
import { cancel as cancelOutboxEntry, enqueue, findWaiting, itemLanded, outboxEntries, overlayPatches, registerOutboxKind, startOutbox, useOutboxKind } from '@/lib/action-outbox';
// Registers the Inbox's outbox handlers before anything saved is replayed.
import '@/lib/communications/inbox-client';
import { INBOX_TABLES, INBOX_UPDATED_EVENT } from '@/lib/communications/inbox-types';
import { INBOX_CACHE_PREFIX, INBOX_TABLE_NAMES } from '@/lib/communications/db';
import { PM_SCHEMA } from '@/lib/supabase/schema';
import { parsePaymentRuleError } from '@/lib/invoice-payments';
import { restoreFromTrash, TRASH_TABLES, TrashError, type TrashTable } from '@/lib/supabase/trash';
import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import { demoChangeRun, demoUndoRun, type DemoRunContext, type DemoRunEntry } from '@/lib/template-run-demo';
import type { ChangeTemplateRunInput, TemplateRunChangeResult, TemplateRunMove } from '@/lib/template-run-view';
import { afterEdit, oneEachRun, type DateQuestion, type SettleAnswer } from '@/lib/date-questions';
import type { DelayInput, TaskDelay } from '@/lib/task-delays';
import { demoCorrectDelay, demoDelay, demoChangeDelay } from '@/lib/task-delays-demo';
import { localStarts } from '@/lib/template-ui';
import { planStart, workingDaysBetween } from '@/lib/template-run';
import { assignTemplateKeys, keyDatesOf, mainKeyDate, ownerRoleOf, plannedDateIssues, runDatesOf, RUNNER, type PlannedTask, type RunTaskTemplateInput, type TaskTemplateRunResult } from '@/lib/task-templates';
import { toLocalDateString } from '@/lib/date-utils';
import { agentRefusalWords } from '@/lib/agent-refusal';

// A refused move to Trash says why (time on an invoice, payments from an
// accounting connection, no permission); anything else gets the fallback.
function trashFailure(error: unknown, fallback: string): string {
  return error instanceof TrashError && (error.reason === 'blocked' || error.reason === 'forbidden') ? error.message : fallback;
}

// Best-effort nudge so the webhook dispatcher runs right after a change (an
// invoice, or a task or comment an agent harness may be waiting on),
// delivering the event immediately. The DB trigger already enqueued (or not);
// this only flushes. Silently no-ops while Webhooks is off.
function kickWebhookDispatch(): void {
  fetch('/api/internal/webhooks/dispatch', { method: 'POST' }).catch(() => {});
}

// ── Realtime live-sync ──────────────────────────────────────────
// Postgres change events are used purely as invalidation pings: each published
// table maps to a store slice, and pending slices are refetched through the
// same permission-aware paths the initial load uses. Payloads are never merged
// directly, so RLS sanitization, joins, and computed fields stay correct by
// construction (a raw row lacks assignee_ids, criteria, dependencies_met, and
// API-stripped billing fields).
type RealtimeSlice =
  | 'tasks' | 'projects' | 'team' | 'contacts' | 'contactEmails' | 'leads' | 'activities'
  | 'agentActivity' | 'portal' | 'files' | 'timeEntries' | 'credentials'
  | 'invoices' | 'suggestions' | 'goals' | 'notifications' | 'comms' | 'emails' | 'reminders' | 'taskUpdates';

/**
 * Approving and declining a task suggestion: one server call each (the
 * server claims it, makes the task with its criteria and links its email in
 * one go), sent through the action outbox so it shows at once and survives
 * leaving the page. Bulk sends { action, ids } and answers { results }.
 */
export const SUGGESTION_OUTBOX_KIND = 'suggestion';
export const suggestionApproveUrl = (id: string) => `/api/workspace/task-suggestions/${id}/approve`;
export const SUGGESTIONS_BULK_URL = '/api/workspace/task-suggestions/bulk';
type SuggestionTaskOverrides = { priority?: string; assigned_to?: string | null; due_date?: string | null; project_id?: string; task_type?: string | null; ai_readiness?: AiReadiness | null };

/** `silent` skips the per-task error toast, for bulk actions that report one summary. */
export interface TaskWriteOptions {
  silent?: boolean;
  /** Demo only: why it gets later, asked already. What follows moves with it and nobody asks again. */
  delay?: DelayInput;
}

/** A dataset the boot load can fail to read. */
export type LoadKey = RealtimeSlice | 'apiKeys' | 'businessSettings' | 'employeeEarnings' | 'retainerFinance';

/** How a failed dataset is named to the user. */
export const LOAD_KEY_LABELS: Record<LoadKey, string> = {
  tasks: 'tasks',
  projects: 'projects',
  team: 'the team',
  contacts: 'contacts',
  contactEmails: 'contact email addresses',
  leads: 'leads',
  activities: 'activity',
  agentActivity: 'agent activity',
  portal: 'portal settings',
  files: 'files',
  timeEntries: 'time entries',
  credentials: 'credentials',
  invoices: 'invoices',
  suggestions: 'suggestions',
  goals: 'goals',
  reminders: 'reminders',
  taskUpdates: 'unread tasks',
  notifications: 'notifications',
  comms: 'client emails',
  emails: 'the inbox',
  apiKeys: 'API keys',
  businessSettings: 'business settings',
  employeeEarnings: 'your earnings',
  retainerFinance: 'revenue splits',
};

async function fetchWorkspaceData<T>(path: string): Promise<T> {
  const response = await fetch(path, { cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Workspace request failed');
  return payload.data as T;
}

const REALTIME_TABLE_SLICES: Record<string, RealtimeSlice> = {
  tasks: 'tasks',
  task_assignees: 'tasks',
  task_acceptance_criteria: 'tasks',
  task_dependencies: 'tasks',
  task_comments: 'tasks',
  task_reviews: 'tasks',
  projects: 'projects',
  project_members: 'projects',
  team_members: 'team',
  contacts: 'contacts',
  project_contacts: 'contacts',
  leads: 'leads',
  lead_members: 'leads',
  lead_interactions: 'leads',
  lead_proposals: 'leads',
  lead_fields: 'leads',
  lead_contacts: 'leads',
  activities: 'activities',
  agent_activities: 'agentActivity',
  portal_settings: 'portal',
  portal_updates: 'portal',
  portal_update_attachments: 'portal',
  entity_files: 'files',
  project_time_entries: 'timeEntries',
  time_entry_tasks: 'timeEntries',
  project_credentials: 'credentials',
  project_invoices: 'invoices',
  invoice_time_entry_allocations: 'invoices',
  task_suggestions: 'suggestions',
  project_goals: 'goals',
  reminders: 'reminders',
  // Changes on tasks and this member's looks at them: what reads as unread.
  task_events: 'taskUpdates',
  task_views: 'taskUpdates',
  team_member_notifications: 'notifications',
  client_communications: 'comms',
  // Its own slice: a contact_emails failure must never make contacts look failed.
  contact_emails: 'contactEmails',
  // The Inbox reads through session routes; these are invalidation pings
  // (Inbox tables, in pm since 2.0, keep their communications.<name> labels).
  ...Object.fromEntries(INBOX_TABLES.map((table) => [table, 'emails'])),
};

// A catch-up (no event) or a change to portal content always wins the batch.
export function portalRefreshScope(
  pending?: 'settings' | 'all',
  event?: { table: string; eventType: string },
): 'settings' | 'all' {
  return pending !== 'all' && event?.table === 'portal_settings' && event.eventType === 'UPDATE'
    ? 'settings' : 'all';
}

const ALL_REALTIME_SLICES = [...new Set(Object.values(REALTIME_TABLE_SLICES))];

// Slices that a record moving into or out of Trash changes. A project owns
// everything under it; a task carries its reminders and time-entry links; a
// contact its emails and lead links; a time entry or invoice the other's
// billed hours.
const TRASH_SIDE_SLICES: Partial<Record<string, RealtimeSlice[]>> = {
  tasks: ['reminders', 'timeEntries'],
  contacts: ['contactEmails', 'leads'],
  project_time_entries: ['invoices'],
  project_invoices: ['timeEntries'],
  invoice_payments: ['invoices'],
};

// Tables that change what another slice shows: an invoice says which hours are fixed.
const REALTIME_SIDE_SLICES: Partial<Record<string, RealtimeSlice[]>> = {
  project_invoices: ['timeEntries'],
  invoice_time_entry_allocations: ['timeEntries'],
};

const NO_LONGER_IN_TRASH = 'This is no longer in Trash. Someone may have restored it already.';

function trashSlices(recordType: string): RealtimeSlice[] {
  if (recordType === 'projects') return ALL_REALTIME_SLICES;
  const own = REALTIME_TABLE_SLICES[recordType];
  return [...new Set([...(own ? [own] : []), ...(TRASH_SIDE_SLICES[recordType] ?? [])])];
}

// Bursts (a task insert plus its assignees, criteria, and dependencies) land
// as separate events; this window collapses them into one refetch per slice.
const REALTIME_DEBOUNCE_MS = 400;
// A tab hidden longer than this refetches everything on return, covering
// events missed while the websocket was suspended (laptop sleep, mobile).
const REALTIME_CATCHUP_AFTER_MS = 60_000;

interface AppContextType extends TimeTracking {
  // Data
  /**
   * Every project this person can read, hidden or not. Lookups, money and
   * time use it (names on time entries, invoices, payroll, rates), so totals
   * reconcile whatever Settings > Workspace > Projects shows.
   */
  projects: Project[];
  /**
   * The projects lists, pickers and navigation offer: only the home project
   * while the workspace is set to <name> only (the others are hidden, not
   * deleted), else the same as projects.
   */
  visibleProjects: Project[];
  /** Tasks of the visible projects: lists, pickers and nav. */
  tasks: Task[];
  /** Every task this person can read, hidden project or not: reporting (agent analytics, run feeds) stays whole. */
  allTasks: Task[];
  /**
   * The home project while the workspace shows only it (Settings > Workspace >
   * Projects, <name> only), else null. The other projects are hidden, not
   * deleted: projects and getProject still hold them, so money and time stay whole.
   */
  homeOnly: { id: string; name: string } | null;
  team: TeamMember[];
  contacts: Contact[];
  /** Every address of every readable contact; the primary mirrors contacts.email. */
  contactEmails: ContactEmail[];
  projectContacts: ProjectContact[];
  leads: Lead[];
  leadInteractions: LeadInteraction[];
  leadProposals: LeadProposal[];
  leadFields: LeadField[];
  leadContacts: LeadContact[];
  activities: TeamActivity[];
  portalSettings: PortalSettings[];
  portalUpdates: PortalUpdate[];
  entityFiles: EntityFile[];
  apiKeys: ApiKey[];
  projectCredentials: ProjectCredentialListItem[];
  projectInvoices: ProjectInvoice[];
  businessSettings: BusinessSettings | null;
  employeeEarnings: EmployeeEarningsData | null;
  earningsUpdating: boolean;
  loading: boolean;
  invoicesLoading: boolean;
  /** Datasets that failed to load. Their lists and totals are incomplete until a retry succeeds. */
  loadErrors: LoadKey[];
  /** Re-reads only the failed datasets; data that loaded is never overwritten with a blank. */
  retryFailedLoads: () => Promise<void>;
  /** Re-reads these datasets now, for a change that moves several at once (the home project's setting). */
  refreshData: (keys: LoadKey[]) => Promise<void>;

  // Filters
  filters: FilterState;
  setFilters: (filters: FilterState) => void;
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;

  // Bumped whenever a client-communications row may have been inserted
  // server-side (e.g. after a budget change). Components showing the
  // communication log subscribe to this to refetch without a page reload.
  commsRefreshSignal: number;
  // Bumped when inbox email may have changed (realtime). The Inbox views and
  // the task Source emails list refetch on it; the sidebar badge listens to
  // the matching window event.
  emailsRefreshSignal: number;

  // Project CRUD
  addProject: (project: Omit<Project, 'id' | 'created_at' | 'updated_at'>) => Promise<Project | undefined>;
  /** Resolves true once saved; false after a failure (already toasted and rolled back). */
  updateProject: (id: string, updates: Partial<Project>) => Promise<boolean>;
  deleteProject: (id: string) => Promise<boolean>;

  // Task CRUD
  /** Resolves true once the task is saved; false after a failure (already toasted and rolled back). */
  /** Resolves the saved task; null after a failure (already toasted and rolled back). */
  addTask: (task: Omit<Task, 'id' | 'created_at' | 'updated_at'>) => Promise<Task | null>;
  /** Resolves true once the change is saved; false after a failure (already toasted and rolled back). */
  updateTask: (id: string, updates: Partial<Task>, options?: TaskWriteOptions) => Promise<boolean>;
  reorderTasks: (orders: { id: string; sort_order: number }[]) => void;
  /** Resolves true once deleted; false after a failure (rolled back; toasted unless silent). */
  deleteTask: (id: string, options?: TaskWriteOptions) => Promise<boolean>;
  /** Ends whoever's claim is on a task (managers: a stuck claim). False after a failure (toasted, rolled back). */
  releaseTaskClaim: (id: string) => Promise<boolean>;
  /** A task the server moved to another project (with its subtasks), shown there at once; people taken off it leave it. */
  applyTaskMove: (id: string, projectId: string, removedMemberIds?: string[]) => void;

  // Subtasks: tasks with a parent (see lib/subtasks). Work one with the task
  // actions; these find a task's subtasks and add one by title.
  getSubtasks: (taskId: string) => Task[];
  addSubtask: (parentId: string, title: string) => Promise<Task | null>;
  /** Makes a task a subtask of `parentId`, or top-level again with null. */
  setTaskParent: (taskId: string, parentId: string | null) => Promise<boolean>;
  /**
   * Uses a task template: every task it makes is created on the server at
   * once and shown here at once. Rejects with the server's error (a
   * WorkspaceApiError naming the fields), so the form can say what to fix.
   */
  runTaskTemplate: (templateId: string, input: RunTaskTemplateInput, requestKey?: string) => Promise<TaskTemplateRunResult<Task>>;
  /** Changes work started from a template: its dates, steps and people. Throws what the server refused. */
  changeTemplateRun: (runId: string, input: ChangeTemplateRunInput) => Promise<TemplateRunChangeResult>;
  undoTemplateRunChange: (runId: string, changeId: string) => Promise<void>;
  /** Says why one change to started work made it later, or puts that right. */
  explainTemplateRunChange: (runId: string, changeId: string, delay: DelayInput) => Promise<TaskDelay | null>;
  /** Says why a task is late, with its new date when that is known. Later steps of started work move with it. */
  reportTaskDelay: (taskId: string, delay: DelayInput, dueDate?: string | null) => Promise<void>;
  /** Edits just made that other tasks' later dates wait on, for the one window that asks why. */
  dateQuestions: DateQuestion[];
  /** One reason for all of them: their later dates move. Throws what the server refused; what it saved is not asked again. */
  answerDateQuestions: (delay: DelayInput) => Promise<void>;
  /** Not now: the dates stay waiting, and whoever answers for the work is told. */
  leaveDatesWaiting: () => void;
  /** Puts right what was said about a delay. */
  correctDelay: (delayId: string, delay: DelayInput) => Promise<void>;

  // Acceptance criteria
  addCriterion: (taskId: string, criterion: string) => void;
  toggleCriterion: (taskId: string, criterionId: string) => void;
  updateCriterion: (taskId: string, criterionId: string, criterion: string) => void;
  deleteCriterion: (taskId: string, criterionId: string) => void;

  // Comments
  /** Adds a comment at once (optimistic); answers whether the server kept it. */
  addComment: (taskId: string, text: string, userId: string) => Promise<boolean>;
  updateComment: (taskId: string, commentId: string, text: string) => Promise<boolean>;
  deleteComment: (taskId: string, commentId: string) => Promise<boolean>;

  // Team CRUD
  addTeamMember: (member: Omit<TeamMember, 'id'>) => void;
  /** Resolves true once saved; on failure it rolls back, says so, and resolves false. */
  updateTeamMember: (id: string, updates: Partial<TeamMember>) => Promise<boolean>;
  deleteTeamMember: (id: string) => void;
  upsertLocalTeamMember: (member: TeamMember) => void;

  // Contact CRUD
  addContact: (contact: Omit<Contact, 'id' | 'created_at' | 'updated_at'>) => Promise<Contact | undefined>;
  updateContact: (id: string, updates: Partial<Contact>) => Promise<boolean>;
  deleteContact: (id: string) => Promise<boolean>;
  /** A contact's addresses, primary first. */
  getContactEmails: (contactId: string) => ContactEmail[];
  /**
   * Makes the contact's addresses match `drafts` (add, edit, remove, set
   * primary). Resolves false after a failure (already toasted, then reloaded
   * from the server so the list shows what was saved).
   */
  saveContactEmails: (contactId: string, drafts: ContactEmailDraft[]) => Promise<boolean>;

  // Project Contact CRUD
  addProjectContact: (projectId: string, contactId: string, role: string, customRole: string | null, isPrimaryClient: boolean) => Promise<boolean>;
  updateProjectContact: (pcId: string, projectId: string, updates: Partial<Pick<ProjectContact, 'role' | 'custom_role' | 'is_primary_client'>>) => void;
  removeProjectContact: (pcId: string, projectId: string) => void;

  // Lead CRUD
  addLead: (lead: Omit<Lead, 'id' | 'created_at' | 'updated_at'>) => Promise<boolean>;
  updateLead: (id: string, updates: Partial<Lead>) => Promise<boolean>;
  deleteLead: (id: string) => Promise<boolean>;
  /**
   * Answers the new project's id once saved, or null in demo mode. On a
   * failure it rolls back, says so, and rejects with the server's error.
   */
  convertLead: (leadId: string, projectName: string, projectColor: string, projectDescription: string) => Promise<string | null>;

  // Lead Interaction CRUD
  addLeadInteraction: (interaction: Omit<LeadInteraction, 'id' | 'created_at' | 'updated_at'>) => Promise<boolean>;
  updateLeadInteraction: (id: string, updates: Partial<LeadInteraction>) => Promise<boolean>;
  deleteLeadInteraction: (id: string) => Promise<boolean>;

  // Lead Proposal CRUD
  addLeadProposal: (proposal: Omit<LeadProposal, 'id' | 'created_at' | 'updated_at'>) => Promise<boolean>;
  updateLeadProposal: (id: string, updates: Partial<LeadProposal>) => Promise<boolean>;
  deleteLeadProposal: (id: string) => Promise<boolean>;

  // Lead Field CRUD
  setLeadField: (leadId: string, fieldKey: string, value: string) => void;
  /** True once it is in Trash (so Undo makes sense); false when the delete failed and was rolled back. */
  deleteLeadField: (id: string, leadId: string) => Promise<boolean>;

  // Lead Contact CRUD
  addLeadContact: (leadId: string, contactId: string, role: string, customRole: string | null, isPrimaryClient: boolean) => Promise<void>;
  updateLeadContact: (lcId: string, leadId: string, updates: Partial<Pick<LeadContact, 'role' | 'custom_role' | 'is_primary_client'>>) => void;
  removeLeadContact: (lcId: string, leadId: string) => void;

  // Portal Settings CRUD
  upsertPortalSettings: (projectId: string, settings: Partial<Omit<PortalSettings, 'id' | 'project_id' | 'created_at' | 'updated_at'>>) => void;
  updatePortalSlug: (projectId: string, newSlug: string) => Promise<void>;

  // Portal Update CRUD
  savePortalUpdate: (
    update: Pick<PortalUpdate, 'id' | 'project_id' | 'title' | 'content' | 'update_type'>,
    editing: boolean,
    files: Pick<PortalUpdateAttachment, 'id' | 'name' | 'file_url' | 'file_size' | 'mime_type'>[],
    removedIds: string[],
  ) => Promise<void>;
  deletePortalUpdate: (id: string) => Promise<boolean>;
  getPortalUpdates: (projectId: string) => PortalUpdate[];

  // Portal Update Attachment CRUD
  portalUpdateAttachments: PortalUpdateAttachment[];
  getPortalUpdateAttachments: (updateId: string) => PortalUpdateAttachment[];
  deletePortalUpdateAttachment: (id: string) => void;

  // Entity File CRUD
  /** Resolves true once the row is saved; false after a failure (already toasted and rolled back). */
  addEntityFile: (file: Omit<EntityFile, 'id' | 'created_at' | 'updated_at'>) => Promise<boolean>;
  renameEntityFile: (id: string, name: string) => void;
  /** Point an existing file at new content (a note edit). Resolves false after a toasted failure. */
  replaceEntityFileContent: (id: string, content: Pick<EntityFile, 'name' | 'file_url' | 'file_size' | 'mime_type'>) => Promise<boolean>;
  deleteEntityFile: (id: string) => Promise<boolean>;
  updateEntityFileVisibility: (id: string, visibility: 'internal' | 'external') => void;
  getEntityFiles: (entityType: EntityFileType, entityId: string) => EntityFile[];

  // API Key CRUD
  /** Creates a key on the server; resolves to the full key, shown once, or undefined on failure. */
  /** expiresInDays: days until it ends, null for no expiry; left out, the workspace's personal key lifetime. */
  addApiKey: (name: string, scopes: string[], expiresInDays?: number | null) => Promise<string | undefined>;
  /** As addApiKey, resolving to the new key's row with its secret (shown once), for a screen that acts on the key next. */
  createApiKey: (name: string, scopes: string[], expiresInDays?: number | null) => Promise<{ key: ApiKey; secret: string } | undefined>;
  revokeApiKey: (id: string) => Promise<boolean>;
  /** Renames a key and/or replaces its scopes on the server; the secret stays the same. Throws the server's message on failure. */
  updateApiKey: (id: string, changes: { name?: string; scopes?: string[] }) => Promise<ApiKey | undefined>;
  /** Replaces a key: the successor's secret comes back once, and the old key ends after overlapHours. Throws the server's words. */
  replaceApiKey: (id: string, stopOldNow: boolean) => Promise<{ secret: string; expires_at: string | null; old_stopped: boolean }>;
  finishKeyReplace: (id: string, keep: 'new' | 'old') => Promise<void>;
  /** Pauses or resumes a key: it keeps its secret and is refused while paused. Shown at once; throws the server's words (and rolls back) on failure. */
  setApiKeyPaused: (id: string, paused: boolean) => Promise<ApiKey>;

  // Agent data (loaded while the AI agents module is on)
  projectGoals: ProjectGoal[];
  taskSuggestions: TaskSuggestion[];
  agentActivity: AgentActivity[];

  // Project Goal CRUD
  addGoal: (goal: { project_id: string; title: string; description?: string; target_date?: string | null; status?: string }) => Promise<ProjectGoal | undefined>;
  updateGoal: (id: string, updates: Partial<ProjectGoal>) => void;
  archiveGoal: (id: string) => void;

  /**
   * Whether a task is unread for the signed-in member. new: made by someone
   * or something else (another person, an agent, an API key, even one of
   * their own) since tracking began, and never opened by them. updated:
   * changed by someone else since they last opened it. Their own changes in
   * the app never count.
   */
  taskUnread: (task: Task) => 'new' | 'updated' | null;
  /** What changed on a task since this member last opened it. */
  getTaskUpdate: (taskId: string) => TaskUpdate | undefined;
  /** Opening a task: it is read for this member. */
  markTaskSeen: (taskId: string) => void;
  /** Mark all read. */
  markTasksSeen: (taskIds: string[]) => Promise<void>;

  // Reminders: open ones, and ones finished in the last 30 days
  reminders: Reminder[];
  addReminder: (fields: ReminderFields) => Promise<Reminder | undefined>;
  updateReminder: (id: string, updates: Partial<ReminderFields>) => Promise<void>;
  deleteReminder: (id: string) => Promise<boolean>;
  /** Everything in Trash the member may restore, newest first. */
  loadTrash: () => Promise<TrashItem[]>;
  /** Brings a record back from Trash; false after a refusal (already toasted with the reason). */
  restoreRecord: (recordType: string, id: string) => Promise<boolean>;

  // Task Suggestion review actions
  /** Shows at once and answers true; the outbox sends it (a refusal comes back with Retry). */
  approveSuggestion: (id: string, taskOverrides: SuggestionTaskOverrides, reviewedBy: string) => Promise<boolean>;
  declineSuggestion: (id: string, reviewedBy: string) => Promise<boolean>;
  /** Approve several BUNDLED suggestions as one composed task. */
  approveSuggestionBundle: (ids: string[], overrides: { title?: string; priority?: string; assigned_to?: string | null; due_date?: string | null; task_type?: string | null; ai_readiness?: AiReadiness | null }, reviewedBy: string) => Promise<boolean>;
  /** Manually tie pending suggestions together (same project). */
  bundleSuggestions: (ids: string[]) => Promise<boolean>;
  /** Remove one suggestion from its bundle; the agent never re-bundles it. */
  unbundleSuggestion: (id: string) => Promise<boolean>;
  rejectSuggestion: (id: string, reason: string | undefined, reviewedBy: string) => Promise<boolean>;
  requestInfoOnSuggestion: (id: string, infoRequest: string, reviewedBy: string) => Promise<boolean>;
  /**
   * Takes back a decline, a reject or a request for info (Undo): shows the
   * suggestion as it was at once, after the review's own save has landed,
   * and deactivates a reject's lesson. `before` is the row as it was.
   */
  undoSuggestionReview: (before: TaskSuggestion) => Promise<boolean>;
  /** Resolves true once saved; a failed save is reverted and toasted. */
  updateSuggestion: (id: string, updates: Partial<TaskSuggestion>) => Promise<boolean>;
  bulkApproveSuggestions: (ids: string[]) => Promise<number>;
  bulkRejectSuggestions: (ids: string[], reason?: string) => Promise<number>;
  bulkDeclineSuggestions: (ids: string[]) => Promise<number>;

  // Agent helpers
  getGoalsByProject: (projectId: string) => ProjectGoal[];
  getSuggestionsByGoal: (goalId: string) => TaskSuggestion[];

  // Time tracking (the rest is TimeTracking, lib/use-time-tracking)
  getTimeEntriesByProject: (projectId: string) => TimeEntry[];

  // Credential CRUD
  addCredential: (projectId: string, data: { label: string; category: string; fields: Record<string, string> }) => Promise<ProjectCredentialListItem | undefined>;
  updateCredential: (id: string, data: { label?: string; category?: string; fields?: Record<string, string> }) => Promise<boolean>;
  deleteCredential: (id: string) => Promise<boolean>;
  /** Who else can open it, replacing the list. False when it was not saved. */
  shareCredential: (id: string, memberIds: string[]) => Promise<boolean>;
  /** Its values, or null when they could not be read (the caller says so). */
  revealCredential: (id: string) => Promise<CredentialPayload | null>;
  getCredentialsByProject: (projectId: string) => ProjectCredentialListItem[];

  // Invoice CRUD
  addInvoice: (invoice: Omit<ProjectInvoice, 'id' | 'created_at' | 'updated_at'>) => Promise<ProjectInvoice | undefined>;
  updateInvoice: (id: string, updates: Partial<ProjectInvoice>) => Promise<boolean>;
  deleteInvoice: (id: string) => Promise<boolean>;
  recordInvoicePayment: (
    invoiceId: string,
    payment: { amount: number; paid_date: string; method: InvoicePaymentMethod | null; reference: string | null },
  ) => Promise<boolean>;
  removeInvoicePayment: (invoiceId: string, paymentId: string) => Promise<boolean>;
  getInvoicesByProject: (projectId: string) => ProjectInvoice[];
  getInvoicesByContact: (contactId: string) => ProjectInvoice[];

  // Business Settings (singleton)
  /** False when the change did not save (the store has toasted and rolled back). */
  updateBusinessSettings: (updates: Partial<Omit<BusinessSettings, 'id' | 'created_at' | 'updated_at'>>) => Promise<boolean>;

  // Helpers
  getProject: (id: string) => Project | undefined;
  getTasksByProject: (projectId: string) => Task[];
  getTeamMember: (id: string) => TeamMember | undefined;
  getContact: (id: string) => Contact | undefined;
  getContactsByProject: (projectId: string) => ProjectContact[];
  getPrimaryClient: (projectId: string) => ProjectContact | undefined;
  getProjectsByContact: (contactId: string) => Project[];
  getLead: (id: string) => Lead | undefined;
  getInteractionsByLead: (leadId: string) => LeadInteraction[];
  getProposalsByLead: (leadId: string) => LeadProposal[];
  getUpcomingFollowUps: (leadId: string) => LeadInteraction[];
  getFieldsByLead: (leadId: string) => LeadField[];
  getLeadFieldValue: (leadId: string, fieldKey: string) => string | undefined;
  getContactsByLead: (leadId: string) => LeadContact[];
  getPrimaryLeadContact: (leadId: string) => LeadContact | undefined;
  getPortalSettings: (projectId: string) => PortalSettings | undefined;
}

export const defaultFilters: FilterState = {
  status: [],
  priority: [],
  assigneeIds: [],
  tags: [],
  search: '',
};

const AppContext = createContext<AppContextType | undefined>(undefined);

function useAgentRows<T extends { project_id: string | null }>(scope: AgentReadScope) {
  const [state, setState] = useState({ scope, generation: 0, rows: [] as T[] });
  if (state.scope !== scope) setState(reduceAgentRows(state, { scope }));
  const setRows = (value: SetStateAction<T[]>) => setState(current => reduceAgentRows(current, { generation: state.generation, value }));
  return [state.rows, setRows] as const;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const { user, teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const agentScopes = useMemo(() => agentReadScopes(access, isDemoMode), [access, isDemoMode]);
  const [projects, setProjectsState] = useState<Project[]>([]);
  // Settings > Workspace > Projects as the boot load read it (see homeOnly below).
  const [bootProjectsMode, setBootProjectsMode] = useState<ProjectsModeView | null>(null);
  const [tasks, setTasksState] = useState<Task[]>([]);
  const [dateQuestions, setDateQuestions] = useState<DateQuestion[]>([]);
  // The latest edit of each step: an answer to an earlier one, arriving late, asks nothing.
  const latestSettle = useRef(new Map<string, number>());
  const [team, setTeamState] = useState<TeamMember[]>([]);
  const [contacts, setContactsState] = useState<Contact[]>([]);
  const [contactEmails, setContactEmailsState] = useState<ContactEmail[]>([]);
  const [projectContacts, setProjectContactsState] = useState<ProjectContact[]>([]);
  const [leads, setLeadsState] = useState<Lead[]>([]);
  const [leadInteractions, setLeadInteractionsState] = useState<LeadInteraction[]>([]);
  const [leadProposals, setLeadProposalsState] = useState<LeadProposal[]>([]);
  const [leadFields, setLeadFieldsState] = useState<LeadField[]>([]);
  const [leadContacts, setLeadContactsState] = useState<LeadContact[]>([]);
  const [activities, setActivitiesState] = useState<TeamActivity[]>([]);
  const [portalSettings, setPortalSettingsState] = useState<PortalSettings[]>([]);
  const [portalUpdates, setPortalUpdatesState] = useState<PortalUpdate[]>([]);
  const [portalUpdateAttachments, setPortalUpdateAttachmentsState] = useState<PortalUpdateAttachment[]>([]);
  const [entityFiles, setEntityFilesState] = useState<EntityFile[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  // The server's rows; what shows has the writes still waiting laid over them (useTimeTracking).
  const [timeRows, setTimeRowsState] = useState<TimeEntry[]>([]);
  const timeRowsRef = useRef<TimeEntry[]>([]);
  const [projectCredentials, setProjectCredentialsState] = useState<ProjectCredentialListItem[]>([]);
  const [projectInvoices, setProjectInvoicesState] = useState<ProjectInvoice[]>([]);
  const [businessSettings, setBusinessSettings] = useState<BusinessSettings | null>(null);
  // Subscribe to the same answer as Team pay. A live approval or payout
  // replaces both personal views without waiting for another workspace boot.
  const dashboardPayroll = !isDemoMode && !!user && !!teamMemberId && teamMemberId === access?.member_id
    && earningsSource(access) === 'dashboard';
  const payroll = useRead(dashboardPayroll ? payrollRead : null);
  const earningsFailed = payroll.failed || payroll.refreshFailed;
  const employeeEarnings = useMemo(() => {
    if (!teamMemberId || earningsFailed) return null;
    const data = isDemoMode ? { entries: demoTimeEntries, rates: [], adjustments: [], payouts: [], allocations: [] } : payroll.data;
    return data ? memberEarnings(data, teamMemberId) : null;
  }, [isDemoMode, payroll.data, teamMemberId, earningsFailed]);
  const [errors, setLoadErrors] = useState<LoadKey[]>([]);
  const loadErrors = useMemo(() => {
    const visible: LoadKey[] = errors.filter(key => {
      if (key === 'employeeEarnings') return false;
      return key === 'goals' || key === 'suggestions' || key === 'agentActivity' ? !!agentScopes[key] : true;
    });
    if (earningsFailed) visible.push('employeeEarnings');
    return visible;
  }, [errors, agentScopes, earningsFailed]);
  const [projectGoals, setProjectGoalsState] = useAgentRows<ProjectGoal>(agentScopes.goals);
  const [reminders, setRemindersState] = useState<Reminder[]>([]);
  // Task ids this member has opened; null until loaded (or when unreadable), when nothing is new.
  const [seenTaskIds, setSeenTaskIds] = useState<Set<string> | null>(null);
  // What changed since they last opened each task; empty when unreadable.
  const [taskUpdates, setTaskUpdates] = useState<Map<string, TaskUpdate>>(new Map());
  const [taskSuggestions, setTaskSuggestionsState] = useAgentRows<TaskSuggestion>(agentScopes.suggestions);
  const [agentActivityList, setAgentActivityListState] = useAgentRows<AgentActivity>(agentScopes.agentActivity);

  /**
   * When each slice last accepted a LOCAL write.
   *
   * Live-sync refetches replace a whole slice, so one ISSUED before a local
   * write is still carrying the pre-write rows when it lands - and if it
   * lands after that write's own response, it silently undoes it on screen
   * while the database holds the new truth. That was the pause button
   * flashing back to running: the entry really was paused, but an older
   * in-flight refetch overwrote it, and only a reload showed the real state.
   *
   * Every data setter is wrapped to stamp its slice, so no mutator can
   * forget to - including ones nobody has written yet. refreshSlice discards
   * any refetch that began before the newest stamp; the write's own realtime
   * event brings a fresh refetch behind it, so state still converges on the
   * server. Refetch-applied writes stamp too, which harmlessly also makes an
   * older refetch lose to a newer one.
   */
  const sliceMutatedAt = useRef<Partial<Record<RealtimeSlice, number>>>({});
  const markSliceMutated = (slice: RealtimeSlice) => {
    sliceMutatedAt.current[slice] = Date.now();
  };

  const setProjects = (value: SetStateAction<Project[]>) => { markSliceMutated('projects'); setProjectsState(value); };
  const setTasks = (value: SetStateAction<Task[]>) => { markSliceMutated('tasks'); setTasksState(value); };
  const setTeam = (value: SetStateAction<TeamMember[]>) => { markSliceMutated('team'); setTeamState(value); };
  const setContacts = (value: SetStateAction<Contact[]>) => { markSliceMutated('contacts'); setContactsState(value); };
  const setContactEmails = (value: SetStateAction<ContactEmail[]>) => { markSliceMutated('contactEmails'); setContactEmailsState(value); };
  const setProjectContacts = (value: SetStateAction<ProjectContact[]>) => { markSliceMutated('contacts'); setProjectContactsState(value); };
  const setLeads = (value: SetStateAction<Lead[]>) => { markSliceMutated('leads'); setLeadsState(value); };
  const setLeadInteractions = (value: SetStateAction<LeadInteraction[]>) => { markSliceMutated('leads'); setLeadInteractionsState(value); };
  const setLeadProposals = (value: SetStateAction<LeadProposal[]>) => { markSliceMutated('leads'); setLeadProposalsState(value); };
  const setLeadFields = (value: SetStateAction<LeadField[]>) => { markSliceMutated('leads'); setLeadFieldsState(value); };
  const setLeadContacts = (value: SetStateAction<LeadContact[]>) => { markSliceMutated('leads'); setLeadContactsState(value); };
  const setActivities = (value: SetStateAction<TeamActivity[]>) => { markSliceMutated('activities'); setActivitiesState(value); };
  const setPortalSettings = (value: SetStateAction<PortalSettings[]>) => { markSliceMutated('portal'); setPortalSettingsState(value); };
  const setPortalUpdates = (value: SetStateAction<PortalUpdate[]>) => { markSliceMutated('portal'); setPortalUpdatesState(value); };
  const setPortalUpdateAttachments = (value: SetStateAction<PortalUpdateAttachment[]>) => { markSliceMutated('portal'); setPortalUpdateAttachmentsState(value); };
  const setEntityFiles = (value: SetStateAction<EntityFile[]>) => { markSliceMutated('files'); setEntityFilesState(value); };
  const setTimeRows = (value: SetStateAction<TimeEntry[]>) => {
    markSliceMutated('timeEntries');
    timeRowsRef.current = typeof value === 'function' ? value(timeRowsRef.current) : value;
    setTimeRowsState(timeRowsRef.current);
  };
  const setProjectCredentials = (value: SetStateAction<ProjectCredentialListItem[]>) => { markSliceMutated('credentials'); setProjectCredentialsState(value); };
  const setProjectInvoices = (value: SetStateAction<ProjectInvoice[]>) => { markSliceMutated('invoices'); setProjectInvoicesState(value); };
  const setProjectGoals = (value: SetStateAction<ProjectGoal[]>) => { markSliceMutated('goals'); setProjectGoalsState(value); };
  const setReminders = (value: SetStateAction<Reminder[]>) => { markSliceMutated('reminders'); setRemindersState(value); };
  const setTaskSuggestions = (value: SetStateAction<TaskSuggestion[]>) => { markSliceMutated('suggestions'); setTaskSuggestionsState(value); };
  // Approvals and declines still on their way lie over the suggestions as the server last said them.
  const suggestionEntries = useOutboxKind(SUGGESTION_OUTBOX_KIND);
  const shownSuggestions = useMemo(() => overlayPatches(taskSuggestions, suggestionEntries, SUGGESTION_OUTBOX_KIND), [taskSuggestions, suggestionEntries]);
  const setAgentActivityList = (value: SetStateAction<AgentActivity[]>) => { markSliceMutated('agentActivity'); setAgentActivityListState(value); };
  const [filters, setFilters] = useState<FilterState>(defaultFilters);
  const [viewMode, setViewMode] = useState<ViewMode>('board');
  // Background access refreshes must keep open forms mounted. Only wait for
  // the first invoice read of a session with invoice access.
  const invoicesOwner = useRef<string | null>(null);
  const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [commsRefreshSignal, setCommsRefreshSignal] = useState(0);
  const [emailsRefreshSignal, setEmailsRefreshSignal] = useState(0);

  const supabase = createClient();
  const skipSupabase = isDemoMode;
  // The outbox is this member's: what this browser still holds for them is sent now.
  useEffect(() => { startOutbox(isDemoMode ? null : teamMemberId ?? null); }, [teamMemberId, isDemoMode]);

  // Candidate audiences. The server narrows every notification to the members
  // who can open the entity it is about, so "everyone" never reaches a member
  // outside the project or lead.
  const allMemberIds = () => team.map(m => m.id);
  const adminMemberIds = () => team.filter(m => m.role === 'owner' || m.role === 'admin').map(m => m.id);

  // Fire-and-forget: the server checks visibility and preferences, then writes
  // the in-app notification (deduped) and sends any emails.
  const notify = (userIds: string[], title: string, message: string, link: string | null, entityType: string | null, entityId: string | null, category: NotificationCategory, emailOverrides?: { subject?: string; details?: Array<{ label: string; value: string }> }) => {
    if (skipSupabase) return;
    const candidateIds = userIds.filter(id => id !== teamMemberId);
    if (candidateIds.length === 0) return;
    fetch('/api/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient_ids: candidateIds,
        title,
        message: message || '',
        link,
        entity_type: entityType,
        entity_id: entityId,
        category,
        ...(emailOverrides && { email: emailOverrides }),
      }),
    }).catch(() => {});
  };

  /** " in Harbor launch · Acme", for a notice about a task, and the same as rows of its email. */
  const placeOf = (task: Pick<Task, 'project_id' | 'initiative_id'>) => {
    const project = projects.find(p => p.id === task.project_id)?.name;
    const section = task.initiative_id ? peekRead(projectSectionNamesRead(isDemoMode))?.get(task.initiative_id) : undefined;
    const place = taskPlace(section, project);
    return {
      where: place ? ` in ${place}` : '',
      rows: [...(project ? [{ label: 'Project', value: project }] : []), ...(section ? [{ label: 'Section', value: section }] : [])],
    };
  };

  // Fire-and-forget: the server writes the notice about something this person
  // just added (a comment, a file) from the record itself and sends it to
  // whoever can open it. Guests' comments and uploads reach the team this way.
  const announce = (kind: 'task_comment' | 'entity_file', id: string) => {
    if (skipSupabase) return;
    fetch('/api/workspace/announce', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, id }),
    }).catch(() => {});
  };

  // Demo mode has no database, so Trash lives here: each delete records what
  // it removed and how to put it back, and Restore runs that.
  // A ref, so the Trash page reads the list as it is right after a restore.
  // `parent` is the record it belongs to besides its project (a comment's
  // task, an interaction's lead), so Restore waits for that one like the
  // database does.
  type DemoTrashEntry = { item: TrashItem; putBack: () => void; parent?: { type: 'tasks' | 'leads' | 'portal_updates'; id: string } };
  const demoTrash = useRef<DemoTrashEntry[]>([]);
  const trashInDemo = (recordType: string, id: string, label: string, context: string | null, projectId: string | null, putBack: () => void,
    parent?: DemoTrashEntry['parent']) => {
    demoTrash.current = [{
      item: {
        record_type: recordType, id, label, context, project_id: projectId,
        deleted_at: new Date().toISOString(), deleted_by: teamMemberId ?? null, deleted_by_name: actorName(), blocker: null,
      },
      putBack,
      parent,
    }, ...demoTrash.current.filter(entry => entry.item.id !== id)];
  };
  // A demo restore adds back what that delete removed and leaves everything
  // else as it is now, so restoring one thing never undoes a later change.
  const putBackRows = <T extends { id: string },>(removed: T[]) => (current: T[]) => {
    const present = new Set(current.map(row => row.id));
    return [...current, ...removed.filter(row => !present.has(row.id))];
  };
  // A comment goes back where it was: ahead of the first row that followed it
  // before the delete.
  const putBackTaskChild = (before: Task | undefined, key: 'comments', childId: string) => {
    const snapshot: Comment[] = before?.[key] ?? [];
    const index = snapshot.findIndex(row => row.id === childId);
    if (!before || index < 0) return;
    const followers = new Set(snapshot.slice(index + 1).map(row => row.id));
    setTasks(current => current.map(task => {
      const rows: Comment[] = task[key];
      if (task.id !== before.id || rows.some(row => row.id === childId)) return task;
      const at = rows.findIndex(row => followers.has(row.id));
      const next = [...rows];
      next.splice(at < 0 ? next.length : at, 0, snapshot[index]);
      return { ...task, [key]: next };
    }));
  };
  const projectName = (projectId: string | null | undefined) => projects.find(p => p.id === projectId)?.name ?? null;

  // Helper: get actor name for notification messages
  const actorName = () => {
    const actor = team.find(m => m.id === teamMemberId);
    return actor?.name || 'Someone';
  };

  // A different person (or demo mode) never sees the last one's cached reads.
  const readsOwner = isDemoMode ? 'demo' : user?.id ?? null;
  useEffect(() => () => clearReads(), [readsOwner]);

  // Fetch all data from Supabase on mount (or load demo data)
  useEffect(() => {
    if (isDemoMode) {
      invoicesOwner.current = null;
      setInvoicesLoading(false);
      // Fresh demo data has nothing in Trash; old entries would restore over it.
      demoTrash.current = [];
      setProjects([...demoProjects]);
      setTasks(demoTasks.map(t => ({ acceptance_criteria: [], blocked_by_ids: [], ...t } as Task)));
      setTeam([...demoTeam]);
      setContacts([...demoContacts]);
      setContactEmails([...demoContactEmails]);
      setProjectContacts([...demoProjectContacts]);
      setLeads([...demoLeads]);
      setLeadInteractions([...demoLeadInteractions]);
      setLeadProposals([...demoLeadProposals]);
      setLeadFields([...demoLeadFields]);
      setLeadContacts([...demoLeadContacts]);
      // Newest first, as the live query returns it.
      setActivities([...demoActivities].sort((a, b) => b.created_at.localeCompare(a.created_at)));
      setPortalSettings([...demoPortalSettings]);
      setPortalUpdates([...demoPortalUpdates]);
      setPortalUpdateAttachments([...demoPortalUpdateAttachments]);
      setEntityFiles([...demoEntityFiles]);
      setTimeRows([...demoTimeEntries]);
      setProjectInvoices([...demoProjectInvoices]);
      setReminders(demoReminders());
      setProjectCredentials([]);
      setBusinessSettings({
        id: 'demo-business-settings',
        // Blank, as a fresh install starts: invoices then show the workspace's brand name.
        business_name: '',
        business_address: '',
        business_email: '',
        business_phone: '',
        payment_terms: 'Upon Receipt',
        payment_instructions: '',
        default_invoice_notes: '',
        excluded_ips: [],
        auto_approve_human_hours: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      if (agentScopes.goals) setProjectGoals([...demoProjectGoals]);
      if (agentScopes.suggestions) setTaskSuggestions([...demoTaskSuggestions]);
      if (agentScopes.agentActivity) setAgentActivityList([...demoAgentActivity]);
      setLoading(false);
      return;
    }

    if (!user || !access) {
      invoicesOwner.current = null;
      setInvoicesLoading(false);
      setLoading(false);
      return;
    }

    let disposed = false;
    const loadData = async () => {
      try {
        const workspaceData = fetchWorkspaceData;
        // One dataset failing must not take down the app, so it falls back to
        // empty. But an empty that is really a failure is recorded, so the
        // shell can say so instead of passing it off as "no data".
        const failed = new Set<LoadKey>();
        const safeLoad = async <T,>(key: LoadKey, label: string, request: Promise<T>, fallback: T): Promise<T> => {
          try {
            return await request;
          } catch (error) {
            console.error(`Failed to load ${label}:`, error);
            failed.add(key);
            return fallback;
          }
        };
        const canReadProjects = hasPermission(access, 'projects.read') || hasPermission(access, 'projects.read_all');
        // RLS narrows the rows for an assigned-only reader; either grant loads.
        const canReadTaskRows = canReadTasks(access);
        const canReadContacts = hasPermission(access, 'contacts.read') || hasPermission(access, 'contacts.read_all') || hasPermission(access, 'contacts.manage');
        const canReadLeads = hasPermission(access, 'leads.read') || hasPermission(access, 'leads.read_all') || hasPermission(access, 'leads.manage');
        const canReadPortal = hasPermission(access, 'portal.read') || hasPermission(access, 'portal.manage');
        const canReadFiles = hasPermission(access, 'files.read') || hasPermission(access, 'files.upload') || hasPermission(access, 'files.manage');
        const canReadTime = hasPermission(access, 'time.manage_own') || hasPermission(access, 'time.read_all') || hasPermission(access, 'time.manage_all');
        const canReadCredentials = hasPermission(access, 'credentials.reveal_shared') || hasPermission(access, 'credentials.manage');
        const canReadInvoices = hasPermission(access, 'invoices.read') || hasPermission(access, 'invoices.manage');
        // Start alongside the workspace. Only invoice consumers need to wait.
        const invoiceVersion = sliceMutatedAt.current.invoices;
        if (!canReadInvoices) invoicesOwner.current = null;
        setInvoicesLoading(canReadInvoices && invoicesOwner.current !== user.id);
        const invoiceRequest = canReadInvoices
          ? fetchAllProjectInvoices(supabase).catch(error => {
              console.error('Failed to load invoices:', error);
              return null;
            })
          : Promise.resolve([]);
        const canReadSettings = hasPermission(access, 'settings.manage') || hasPermission(access, 'billing.manage');
        // Start permitted reads together. Each can fail and retry independently.
        const agentRequest = Promise.all([
          agentScopes.goals ? safeLoad('goals', 'goals', fetchGoals(supabase), null) : null,
          agentScopes.suggestions ? safeLoad('suggestions', 'suggestions', fetchTaskSuggestions(supabase), null) : null,
          agentScopes.agentActivity ? safeLoad('agentActivity', 'agent activity', fetchAgentActivity(supabase), null) : null,
        ]);
        const contactEmailsRequest = canReadContacts
          ? safeLoad<ContactEmail[]>('contactEmails', 'contact emails', fetchContactEmails(supabase), [])
          : Promise.resolve([] as ContactEmail[]);
        // Everyone has reminders (their own at least); RLS narrows the rest.
        const remindersRequest = safeLoad<Reminder[]>('reminders', 'reminders', fetchReminders(supabase), []);
        // Null when the views could not be read: then nothing shows as new, rather than everything.
        const taskViewsRequest = canReadTaskRows
          ? fetchMyTaskViews(supabase).catch(() => null)
          : Promise.resolve([] as string[]);
        const taskUpdatesRequest = canReadTaskRows
          ? fetchMyTaskUpdates(supabase).catch(() => [] as TaskUpdate[])
          : Promise.resolve([] as TaskUpdate[]);
        // The projects mode loads with the boot data, so <name> only never
        // paints the hidden projects first (lists and nav read it at once).
        const projectsModeRequest = canReadProjects
          ? loadRead(projectsModeRead(isDemoMode)).catch(() => null)
          : Promise.resolve(null);
        // Section names too, so a row says which section it is in from its first paint.
        const sectionNamesRequest = canReadTaskRows
          ? loadRead(projectSectionNamesRead(isDemoMode)).catch(() => null)
          : Promise.resolve(null);
        const [projectsData, tasksData, teamData, contactsData, projectContactsData, leadsData, leadInteractionsData, leadProposalsData, leadFieldsData, leadContactsData, activitiesData, portalSettingsData, portalUpdatesData, portalUpdateAttachmentsData, entityFilesData, apiKeysData, timeEntriesData, projectCredentialsData, businessSettingsData] = await Promise.all([
          canReadProjects ? safeLoad('projects', 'projects', workspaceData<Project[]>('/api/workspace/projects'), []) : Promise.resolve([]),
          canReadTaskRows ? safeLoad('tasks', 'tasks', fetchTasks(supabase), []) : Promise.resolve([]),
          safeLoad('team', 'team directory', workspaceData<TeamMember[]>('/api/workspace/team-directory'), []),
          canReadContacts ? safeLoad('contacts', 'contacts', fetchContacts(supabase), []) : Promise.resolve([]),
          canReadContacts ? safeLoad('contacts', 'project contacts', fetchAllProjectContacts(supabase), []) : Promise.resolve([]),
          canReadLeads ? safeLoad('leads', 'leads', fetchLeads(supabase), []) : Promise.resolve([]),
          canReadLeads ? safeLoad('leads', 'lead interactions', fetchLeadInteractions(supabase), []) : Promise.resolve([]),
          canReadLeads ? safeLoad('leads', 'lead proposals', fetchLeadProposals(supabase), []) : Promise.resolve([]),
          canReadLeads ? safeLoad('leads', 'lead fields', fetchLeadFields(supabase), []) : Promise.resolve([]),
          canReadLeads ? safeLoad('leads', 'lead contacts', fetchAllLeadContacts(supabase), []) : Promise.resolve([]),
          safeLoad('activities', 'activities', fetchActivities(supabase), []),
          canReadPortal ? safeLoad('portal', 'portal settings', fetchAllPortalSettings(supabase), []) : Promise.resolve([]),
          canReadPortal ? safeLoad('portal', 'portal updates', fetchAllPortalUpdates(supabase), []) : Promise.resolve([]),
          canReadPortal ? safeLoad('portal', 'portal update attachments', fetchAllPortalUpdateAttachments(supabase), []) : Promise.resolve([]),
          canReadFiles ? safeLoad('files', 'files', fetchAllEntityFiles(supabase), []) : Promise.resolve([]),
          safeLoad('apiKeys', 'API keys', fetchApiKeys(supabase), []),
          canReadTime ? safeLoad('timeEntries', 'time entries', workspaceData<TimeEntry[]>('/api/workspace/time-entries'), []) : Promise.resolve([]),
          canReadCredentials ? safeLoad('credentials', 'credentials', workspaceData<ProjectCredentialListItem[]>('/api/workspace/credentials'), []) : Promise.resolve([]),
          canReadSettings ? safeLoad('businessSettings', 'business settings', fetchBusinessSettings(supabase), null) : Promise.resolve(null),
          // Primes the retainer finance cache inside the boot load, so the money
          // figures paint net of revenue splits the first time instead of
          // painting gross and dropping a moment later.
          hasPermission(access, 'finance.company.read') && !companyReportIssue(access, [])
            ? safeLoad('retainerFinance', 'retainer finance', loadRetainerFinanceInputs(), null)
            : Promise.resolve(null),
        ]);

        const mode = await projectsModeRequest;
        await sectionNamesRequest;
        if (disposed) return;
        setBootProjectsMode(mode);
        setProjects(projectsData);
        setTasks(tasksData);
        setTeam(teamData);
        setContacts(contactsData);
        setContactEmails(await contactEmailsRequest);
        setReminders(await remindersRequest);
        const views = await taskViewsRequest;
        setSeenTaskIds(views ? new Set(views) : null);
        setTaskUpdates(new Map((await taskUpdatesRequest).map((row) => [row.task_id, row])));
        setProjectContacts(projectContactsData);
        setLeads(leadsData);
        setLeadInteractions(leadInteractionsData);
        setLeadProposals(leadProposalsData);
        setLeadFields(leadFieldsData);
        setLeadContacts(leadContactsData);
        setActivities(activitiesData);
        setPortalSettings(portalSettingsData);
        setPortalUpdates(portalUpdatesData);
        setPortalUpdateAttachments(portalUpdateAttachmentsData);
        setEntityFiles(entityFilesData);
        setApiKeys(apiKeysData);

        // Auto-finalize any paused timers that are stale per isStalePause
        // (crossed a midnight AND paused 4h+). This runs silently so users
        // don't see yesterday's paused state on load.
        const staleEntries = findStalePausedEntries(timeEntriesData, (entry) => {
          const member = teamData.find(m => m.id === entry.member_id);
          // The person's own day is their profile zone; teammates' zones may be the unset
          // default, whose skew the age floor in isStalePause absorbs.
          return entry.member_id === teamMemberId ? profileTimeZone(member) : member?.timezone;
        // A change still waiting to be sent decides what the entry is, not this.
        }).filter(entry => !outboxEntries().some(waiting => waiting.targets.includes(entry.id)));
        if (staleEntries.length > 0) {
          await Promise.all(staleEntries.map(async (entry) => {
            const lastEnd = entry.segments[entry.segments.length - 1]?.end;
            if (!lastEnd) return;
            try {
              const response = await fetch('/api/workspace/time-entries', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: entry.id, action: 'stop', at: lastEnd }),
              });
              if (!response.ok) throw new Error('Failed to finalize stale time entry');
              // Mutate the local copy so the first paint already reflects finalization
              entry.end_time = lastEnd;
            } catch (e) {
              console.error('Failed to auto-finalize stale paused timer:', e);
            }
          }));
        }
        setTimeRows(current => refreshedTime(current, timeEntriesData));

        setProjectCredentials(projectCredentialsData);
        setBusinessSettings(businessSettingsData);
        const [goals, suggestions, activity] = await agentRequest;
        if (disposed) return;
        if (goals) setProjectGoals(goals);
        if (suggestions) setTaskSuggestions(suggestions);
        if (activity) setAgentActivityList(activity);
        // Record errors after all the initial slices settle. Invoice data loads separately.
        setLoadErrors(prev => prev.includes('invoices') ? [...failed, 'invoices'] : [...failed]);
        setLoading(false);
        const invoices = await invoiceRequest;
        if (disposed) return;
        invoicesOwner.current = canReadInvoices ? user.id : null;
        if (sliceMutatedAt.current.invoices !== invoiceVersion) return;
        setProjectInvoices(invoices ?? []);
        setLoadErrors(prev => {
          const other = prev.filter(key => key !== 'invoices');
          return invoices ? other : [...other, 'invoices'];
        });
      } catch (err) {
        console.error('Failed to load data:', err);
        toast('error', 'Failed to load data from server');
      } finally {
        if (!disposed) {
          setLoading(false);
          setInvoicesLoading(false);
        }
      }
    };

    loadData();
    return () => { disposed = true; };
  }, [user, access, isDemoMode, agentScopes]);

  // Refetch one slice using the same fetchers and permission gates as the
  // initial load. Kept in a ref so the realtime effect always calls the
  // freshest closure (access can change) without resubscribing the channel.
  const refreshSlice = async (
    slice: RealtimeSlice,
    portal?: { settingsOnly: boolean; disposed: () => boolean; retry: () => void },
  ): Promise<boolean> => {
    if (!access) return false;
    const issuedAt = Date.now();
    /** True when a local write landed while this refetch was in flight. */
    const superseded = () => (sliceMutatedAt.current[slice] ?? 0) >= issuedAt;
    const workspaceData = fetchWorkspaceData;
    try {
      switch (slice) {
        case 'tasks':
          if (canReadTasks(access)) {
            const taskRows = await fetchTasks(supabase);
            if (!superseded()) setTasks(taskRows);
          }
          break;
        case 'projects':
          if (hasPermission(access, 'projects.read') || hasPermission(access, 'projects.read_all')) {
            const projectRows = await workspaceData<Project[]>('/api/workspace/projects');
            if (!superseded()) setProjects(projectRows);
          }
          break;
        case 'team': {
          const teamRows = await workspaceData<TeamMember[]>('/api/workspace/team-directory');
          if (!superseded()) setTeam(teamRows);
          break;
        }
        case 'contacts':
          if (hasPermission(access, 'contacts.read') || hasPermission(access, 'contacts.read_all') || hasPermission(access, 'contacts.manage')) {
            // Contact addresses ride along (the contacts.email trigger edits
            // them), settled on their own: their failure is theirs alone.
            const emailIssuedAt = Date.now();
            const [contactRows, projectContactRows, contactEmailResult] = await Promise.all([
              fetchContacts(supabase),
              fetchAllProjectContacts(supabase),
              fetchContactEmails(supabase).then(
                (rows) => ({ ok: true as const, rows }),
                (error: unknown) => ({ ok: false as const, error }),
              ),
            ]);
            if (contactEmailResult.ok) {
              if ((sliceMutatedAt.current.contactEmails ?? 0) < emailIssuedAt) setContactEmails(contactEmailResult.rows);
              setLoadErrors(prev => prev.includes('contactEmails') ? prev.filter(key => key !== 'contactEmails') : prev);
            } else {
              console.error('Live-sync refetch failed for contactEmails:', contactEmailResult.error);
            }
            if (superseded()) break;
            setContacts(contactRows);
            setProjectContacts(projectContactRows);
          }
          break;
        case 'contactEmails':
          if (hasPermission(access, 'contacts.read') || hasPermission(access, 'contacts.read_all') || hasPermission(access, 'contacts.manage')) {
            const contactEmailRows = await fetchContactEmails(supabase);
            if (!superseded()) setContactEmails(contactEmailRows);
          }
          break;
        case 'leads':
          if (hasPermission(access, 'leads.read') || hasPermission(access, 'leads.read_all') || hasPermission(access, 'leads.manage')) {
            const [leadRows, interactionRows, proposalRows, fieldRows, leadContactRows] = await Promise.all([
              fetchLeads(supabase),
              fetchLeadInteractions(supabase),
              fetchLeadProposals(supabase),
              fetchLeadFields(supabase),
              fetchAllLeadContacts(supabase),
            ]);
            if (superseded()) break;
            setLeads(leadRows);
            setLeadInteractions(interactionRows);
            setLeadProposals(proposalRows);
            setLeadFields(fieldRows);
            setLeadContacts(leadContactRows);
          }
          break;
        case 'activities': {
          const activityRows = await fetchActivities(supabase);
          if (!superseded()) setActivities(activityRows);
          break;
        }
        case 'agentActivity':
          if (!isDemoMode && agentScopes.agentActivity) {
            const agentRows = await fetchAgentActivity(supabase);
            if (!superseded()) setAgentActivityList(agentRows);
          }
          break;
        case 'portal':
          if (hasPermission(access, 'portal.read') || hasPermission(access, 'portal.manage')) {
            const settingsOnly = portal?.settingsOnly && !loadErrors.includes('portal');
            const [settingsRows, updateRows, attachmentRows] = await Promise.all([
              fetchAllPortalSettings(supabase),
              settingsOnly ? null : fetchAllPortalUpdates(supabase),
              settingsOnly ? null : fetchAllPortalUpdateAttachments(supabase),
            ]);
            if (portal?.disposed()) return false;
            if (superseded()) {
              portal?.retry();
              return false;
            }
            setPortalSettings(settingsRows);
            if (settingsOnly) return true; // Never clear an error on the other reads.
            if (updateRows && attachmentRows) {
              setPortalUpdates(updateRows);
              setPortalUpdateAttachments(attachmentRows);
            }
          }
          break;
        case 'files':
          if (hasPermission(access, 'files.read') || hasPermission(access, 'files.upload') || hasPermission(access, 'files.manage')) {
            const fileRows = await fetchAllEntityFiles(supabase);
            if (!superseded()) setEntityFiles(fileRows);
          }
          break;
        case 'timeEntries':
          if (hasPermission(access, 'time.manage_own') || hasPermission(access, 'time.read_all') || hasPermission(access, 'time.manage_all')) {
            const rows = await workspaceData<TimeEntry[]>('/api/workspace/time-entries');
            // Timer buttons write far faster than a refetch round-trip, which
            // is why this slice is the one that visibly lost the race.
            if (superseded()) break;
            setTimeRows(current => refreshedTime(current, rows));
          }
          break;
        case 'credentials':
          if (hasPermission(access, 'credentials.reveal_shared') || hasPermission(access, 'credentials.manage')) {
            const credentialRows = await workspaceData<ProjectCredentialListItem[]>('/api/workspace/credentials');
            if (!superseded()) setProjectCredentials(credentialRows);
          }
          break;
        case 'invoices':
          if (hasPermission(access, 'invoices.read') || hasPermission(access, 'invoices.manage')) {
            const invoiceRows = await fetchAllProjectInvoices(supabase);
            if (!superseded()) setProjectInvoices(invoiceRows);
          }
          break;
        case 'suggestions':
          if (!isDemoMode && agentScopes.suggestions) {
            const suggestionRows = await fetchTaskSuggestions(supabase);
            if (!superseded()) setTaskSuggestions(suggestionRows);
          }
          break;
        case 'goals':
          if (!isDemoMode && agentScopes.goals) {
            const goalRows = await fetchGoals(supabase);
            if (!superseded()) setProjectGoals(goalRows);
          }
          break;
        case 'reminders': {
          const reminderRows = await fetchReminders(supabase);
          if (!superseded()) setReminders(reminderRows);
          break;
        }
        case 'taskUpdates':
          if (canReadTasks(access)) {
            const [views, updates] = await Promise.all([fetchMyTaskViews(supabase), fetchMyTaskUpdates(supabase)]);
            if (!superseded()) {
              setSeenTaskIds(new Set(views));
              setTaskUpdates(new Map(updates.map((row) => [row.task_id, row])));
            }
          }
          break;
        case 'notifications':
          // Nothing to fetch here: notifications are cached reads
          // (reads.ts), already marked stale by invalidateTables above.
          break;
        case 'comms':
          setCommsRefreshSignal(s => s + 1);
          break;
        case 'emails':
          // Like notifications: the Inbox views own their fetches through the
          // session routes; this only tells them (and the badge) to refetch.
          if (canOpenInbox(access)) {
            setEmailsRefreshSignal(s => s + 1);
            window.dispatchEvent(new Event(INBOX_UPDATED_EVENT));
          }
          break;
      }
      // A slice that read cleanly is complete again, whatever the boot load said.
      setLoadErrors(prev => prev.includes(slice) ? prev.filter(key => key !== slice) : prev);
      return true;
    } catch (err) {
      console.error(`Live-sync refetch failed for ${slice}:`, err);
      return false;
    }
  };

  const retryLoad = async (key: LoadKey): Promise<boolean> => {
    try {
      switch (key) {
        case 'apiKeys':
          setApiKeys(await fetchApiKeys(supabase));
          return true;
        case 'businessSettings':
          setBusinessSettings(await fetchBusinessSettings(supabase));
          return true;
        case 'employeeEarnings':
          if (dashboardPayroll) await loadRead(payrollRead, { force: true });
          return true;
        case 'retainerFinance':
          if (hasPermission(access, 'finance.company.read') && !companyReportIssue(access, [])) await loadRetainerFinanceInputs();
          return true;
        default:
          return await refreshSlice(key);
      }
    } catch (err) {
      console.error(`Retry failed for ${key}:`, err);
      return false;
    }
  };

  const refreshData = async (keys: LoadKey[]) => {
    await Promise.all(keys.map(key => retryLoad(key)));
  };
  const refreshDataRef = useRef(refreshData);
  refreshDataRef.current = refreshData;

  const retryFailedLoads = async () => {
    const keys = loadErrors;
    if (keys.length === 0) return;
    const results = await Promise.all(keys.map(async key => ({ key, ok: await retryLoad(key) })));
    const stillFailing = results.filter(result => !result.ok).map(result => result.key);
    setLoadErrors(prev => [...prev.filter(key => !keys.includes(key)), ...stillFailing]);
    if (stillFailing.length > 0) toast('error', 'Some data still could not be loaded');
  };
  const refreshSliceRef = useRef(refreshSlice);
  refreshSliceRef.current = refreshSlice;

  // Live-sync subscription: one channel over the published tables. Change
  // events queue their slice; a short debounce collapses bursts; the flush
  // refetches each queued slice. Focus catch-up and reconnect catch-up
  // refetch everything, since events during the gap are gone for good.
  useEffect(() => {
    if (isDemoMode || !user || !access) return;

    const pending = new Set<RealtimeSlice>();
    const commentTasks = new Set<string>();
    let refreshingTasks = false;
    let refreshingPortal = false;
    let portalScope: ReturnType<typeof portalRefreshScope> | undefined;
    let timer: number | null = null;
    let disposed = false;
    let hadDrop = false;
    let hiddenAt = 0;

    const flush = () => {
      timer = null;
      // Contacts already include their addresses, with separate failure handling.
      if (pending.has('contacts')) pending.delete('contactEmails');
      if (!refreshingPortal && pending.delete('portal')) {
        // Serialize so a later settings ping cannot supersede a full recovery.
        refreshingPortal = true;
        const settingsOnly = portalScope === 'settings';
        portalScope = undefined;
        void refreshSliceRef.current('portal', {
          settingsOnly, disposed: () => disposed, retry: () => queue('portal'),
        }).then(ok => {
          // A failed catch-up leaves content outstanding. Retry it on the next
          // event, even a settings edit, without starting a retry loop.
          if (!ok) portalScope = 'all';
        }).finally(() => {
          refreshingPortal = false;
          if (!disposed && timer === null && pending.has('portal')) timer = window.setTimeout(flush, REALTIME_DEBOUNCE_MS);
        });
      }
      for (const slice of pending) {
        if (slice !== 'tasks' && slice !== 'portal') {
          pending.delete(slice);
          void refreshSliceRef.current(slice);
        }
      }
      if (!refreshingTasks && (pending.has('tasks') || commentTasks.size)) void refreshTasks();
    };

    const queue = (slice: RealtimeSlice, event?: { table: string; eventType: string }) => {
      if (disposed) return;
      if (slice === 'portal') portalScope = portalRefreshScope(portalScope, event);
      pending.add(slice);
      if (timer === null) timer = window.setTimeout(flush, REALTIME_DEBOUNCE_MS);
    };

    // Serialize overlapping batches. A full catch-up always wins over individual
    // comment notifications, including after a disconnect or an unknown delete.
    const refreshTasks = async () => {
      refreshingTasks = true;
      const full = pending.delete('tasks');
      const ids = [...commentTasks];
      commentTasks.clear();
      try {
        if (full || ids.length > 50 || !canReadTasks(access)) {
          await refreshSliceRef.current('tasks');
          return;
        }
        const version = sliceMutatedAt.current.tasks;
        const rows = await fetchTaskComments(supabase, ids);
        if (disposed) return;
        if (version !== sliceMutatedAt.current.tasks || rows.length !== ids.length) {
          queue('tasks');
          return;
        }
        const changed = new Map(rows.map(row => [row.id, row.comments]));
        setTasks(current => current.map(task => changed.has(task.id)
          ? { ...task, comments: changed.get(task.id)! } : task));
      } catch {
        queue('tasks');
      } finally {
        refreshingTasks = false;
        if (!disposed && timer === null && (pending.has('tasks') || commentTasks.size)) {
          timer = window.setTimeout(flush, REALTIME_DEBOUNCE_MS);
        }
      }
    };

    const queueAll = () => {
      ALL_REALTIME_SLICES.forEach(slice => queue(slice));
      invalidateAllReads();
    };

    // The topic must be unique per subscription instance: with a fixed name,
    // React StrictMode's dev double-mount joins the same topic twice and the
    // first unmount's leave tears down the survivor's server-side
    // subscription, leaving a channel that looks subscribed but receives
    // nothing.
    const channel = supabase
      .channel(`workspace-live-sync-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: PM_SCHEMA }, (payload) => {
        // The Inbox's tables (in pm since 2.0) keep their communications.<name> labels.
        if (INBOX_TABLE_NAMES.has(payload.table)) {
          const table = `${INBOX_CACHE_PREFIX}.${payload.table}`;
          invalidateTables([table]);
          const slice = REALTIME_TABLE_SLICES[table];
          if (slice) queue(slice);
          return;
        }
        // Realtime checks RLS on the new row, so a record moved to Trash
        // sends nobody an update; trash_events is the ping that it moved.
        if (payload.table === 'trash_events') {
          const row = payload.new as { table_name?: string } | undefined;
          if (row?.table_name) {
            trashSlices(row.table_name).forEach(slice => queue(slice));
            // Reads that hang on a record's place (questions) list trash_events too.
            invalidateTables([row.table_name, 'trash_events']);
          }
          return;
        }
        // Telemetry writes constantly and is excluded from the narrative query
        // anyway, so refetching on it costs a request and changes nothing. The
        // host publishers post token and runtime rows every minute; without
        // this each one woke a hundred-row refetch, and during a backfill that
        // became hundreds of requests a minute against a query whose answer had
        // not moved.
        if (payload.table === 'agent_activities') {
          const row = (payload.new ?? payload.old) as { activity_type?: string } | undefined;
          if (row?.activity_type && isTelemetryEvent(row.activity_type)) {
            // A finished turn is a row of the run feed: only reads naming it refresh.
            if (row.activity_type === 'turn.completed') invalidateTables([AGENT_TURNS_CACHE_TABLE]);
            return;
          }
        }
        // The home project's setting (projects_mode) shows or hides a project
        // and its tasks at once, so every list that holds them re-reads.
        if (payload.table === 'business_settings') {
          invalidateTables(['business_settings', 'projects', 'tasks']);
          queue('projects');
          queue('tasks');
          void refreshDataRef.current(['businessSettings']);
          return;
        }
        // Screens' cached reads (query-cache) refresh on the same events.
        invalidateTables([payload.table]);
        // Inserts have an unambiguous parent. Edits can reparent a comment
        // and deletes can carry just a primary key, so retain full recovery.
        if (payload.table === 'task_comments' && payload.eventType === 'INSERT') {
          const id = (payload.new as { task_id?: string }).task_id;
          if (id) {
            commentTasks.add(id);
            if (timer === null) timer = window.setTimeout(flush, REALTIME_DEBOUNCE_MS);
            return;
          }
        }
        const slice = REALTIME_TABLE_SLICES[payload.table];
        if (!slice) return;
        queue(slice, payload);
        REALTIME_SIDE_SLICES[payload.table]?.forEach(side => queue(side));
      })
      .subscribe((status, err) => {
        if (disposed) return;
        if (status === 'SUBSCRIBED') {
          // First subscribe needs no catch-up (initial load just ran); after
          // a drop the socket auto-rejoins and we refetch what we missed.
          if (hadDrop) {
            hadDrop = false;
            queueAll();
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          hadDrop = true;
          if (status !== 'CLOSED') {
            console.warn(`[live-sync] realtime channel ${status}`, err?.message ?? '');
          }
        }
      });

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (hiddenAt && Date.now() - hiddenAt > REALTIME_CATCHUP_AFTER_MS) {
        queueAll();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, access, isDemoMode]);

  // Project CRUD
  const addProject = async (project: Omit<Project, 'id' | 'created_at' | 'updated_at'>) => {
    const memberIds = project.member_ids || [];
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const optimistic: Project = {
      ...project,
      id: optimisticId,
      member_ids: memberIds,
      created_at: now,
      updated_at: now,
    };

    setProjects(prev => [optimistic, ...prev]);
    if (skipSupabase) return optimistic;

    // What the server said about a refused project, else a plain line.
    let reason = 'Failed to create project';
    try {
      const response = await fetch('/api/workspace/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(project),
      });
      const payload = await response.json();
      if (!response.ok) {
        reason = payload.error || reason;
        throw new Error(reason);
      }
      const newProject = payload.data as Project;
      setProjects(prev => prev.map(p => p.id === optimisticId ? newProject : p));

      // If the project was created with a budget set, log that as a
      // null -> value transition in project_budget_history.
      const initialType = newProject.budget_type ?? null;
      const initialValue = newProject.budget_value ?? null;
      if (initialType !== null || initialValue !== null) {
        fetch(`/api/projects/${newProject.id}/budget-change`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            oldType: null,
            oldValue: null,
            newType: initialType,
            newValue: initialValue,
          }),
        }).catch(() => {});
      }

      notify(allMemberIds(), `New project: "${newProject.name}"`, `${actorName()} created a new project.`, `/projects/${newProject.id}`, 'project', newProject.id, 'project_created', {
        subject: `New project: ${newProject.name}`,
        details: [
          { label: 'Project', value: newProject.name },
          { label: 'Created by', value: actorName() },
        ],
      });
      return newProject;
    } catch (err) {
      setProjects(prev => prev.filter(p => p.id !== optimisticId));
      toast('error', reason);
      return undefined;
    }
  };

  const updateProject = async (id: string, updates: Partial<Project>): Promise<boolean> => {
    const prev = projects;
    const projectBefore = projects.find(p => p.id === id);
    setProjects(p => p.map(proj =>
      proj.id === id ? { ...proj, ...updates, updated_at: new Date().toISOString() } : proj
    ));
    if (skipSupabase) return true;

    // What the server said about a refused save, else a plain line.
    let reason = 'Failed to update project';
    try {
      const response = await fetch('/api/workspace/projects', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...updates }),
      });
      const payload = await response.json();
      if (!response.ok) {
        reason = payload.error || reason;
        throw new Error(reason);
      }
      setProjects(current => current.map(project => project.id === id ? payload.data as Project : project));

      // Auto-sync portal slug when project name changes
      if (updates.name && updates.name !== projectBefore?.name) {
        const portalExists = portalSettings.find(ps => ps.project_id === id);
        if (portalExists) {
          const newSlug = generatePortalSlug(updates.name);
          updatePortalSlugAction(id, newSlug);
        }
      }

      if (projectBefore) {
        notify(allMemberIds(), `"${projectBefore.name}" was updated`, `${actorName()} updated the project.`, `/projects/${id}`, 'project', id, 'project_updates');

        // Notify when autonomous agents are toggled
        if (updates.autonomous_enabled !== undefined && updates.autonomous_enabled !== projectBefore.autonomous_enabled) {
          const action = updates.autonomous_enabled ? 'enabled' : 'disabled';
          notify(adminMemberIds(), `Autonomous agents ${action} on "${projectBefore.name}"`, `${actorName()} ${action} autonomous agents for this project.`, '/agent', 'project', id, 'agent_autonomous');
        }

        // Fire the budget-change endpoint whenever either budget field moves.
        // The endpoint logs every transition to project_budget_history (type
        // changes, first-time set, clears, numeric changes) and conditionally
        // dispatches the client-facing notification via handleBudgetChange.
        const oldType = projectBefore.budget_type ?? null;
        const oldValue = projectBefore.budget_value ?? null;
        const newType = updates.budget_type !== undefined
          ? (updates.budget_type ?? null)
          : oldType;
        const newValue = updates.budget_value !== undefined
          ? (updates.budget_value ?? null)
          : oldValue;
        const budgetFieldTouched =
          updates.budget_type !== undefined || updates.budget_value !== undefined;
        const budgetActuallyChanged = oldType !== newType || oldValue !== newValue;
        if (budgetFieldTouched && budgetActuallyChanged) {
          // Awaited so the communication log can refetch once the server's
          // handleBudgetChange has finished inserting any pending row.
          try {
            await fetch(`/api/projects/${id}/budget-change`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ oldType, oldValue, newType, newValue }),
            });
          } catch {
            // Budget history / notification is best-effort; don't fail the
            // project update the user just made.
          }
          invalidateTables(['project_budget_history']);
          setCommsRefreshSignal(s => s + 1);
        }
      }
      return true;
    } catch {
      setProjects(rollbackScope(prev, proj => proj.id === id));
      toast('error', reason);
      return false;
    }
  };

  const deleteProject = async (id: string): Promise<boolean> => {
    const prev = projects;
    const prevTasks = tasks;
    const prevPc = projectContacts;
    const deletedProject = projects.find(p => p.id === id);
    setProjects(p => p.filter(proj => proj.id !== id));
    setTasks(t => t.filter(task => task.project_id !== id));
    setProjectContacts(pc => pc.filter(p => p.project_id !== id));
    if (skipSupabase) {
      trashInDemo('projects', id, deletedProject?.name ?? 'Project', null, id, () => {
        setProjects(putBackRows(prev.filter(proj => proj.id === id)));
        setTasks(putBackRows(prevTasks.filter(task => task.project_id === id)));
        setProjectContacts(putBackRows(prevPc.filter(pc => pc.project_id === id)));
      });
      return true;
    }

    try {
      const response = await fetch(`/api/workspace/projects?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!response.ok) {
        const payload = await response.json();
        if (response.status === 403 || response.status === 409) throw new TrashError(response.status === 403 ? 'forbidden' : 'blocked', payload.error);
        throw new Error(payload.error || 'Failed to delete project');
      }
      if (deletedProject) {
        notify(allMemberIds(), `Project "${deletedProject.name}" was moved to Trash`, `${actorName()} moved the project to Trash.`, '/projects', 'project', id, 'project_deleted');
      }
      // Its time, invoices, files and reminders went with it.
      trashSlices('projects').forEach(slice => { void refreshSlice(slice); });
      return true;
    } catch (err) {
      setProjects(rollbackScope(prev, proj => proj.id === id));
      setTasks(rollbackScope(prevTasks, task => task.project_id === id));
      setProjectContacts(rollbackScope(prevPc, pc => pc.project_id === id));
      toast('error', trashFailure(err, 'Failed to delete project'));
      return false;
    }
  };

  // Task and comment events (task.*, comment.created) wait in the webhook
  // outbox; send them now, only while Webhooks is on.
  const kickWorkWebhooks = () => {
    if (isModuleEnabled(access, 'webhooks')) kickWebhookDispatch();
  };

  // Task CRUD
  const addTask = async (task: Omit<Task, 'id' | 'created_at' | 'updated_at'>): Promise<Task | null> => {
    const assigneeIds = task.assignee_ids || [];
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    // A subtask is in its parent's section (the database sets it the same way).
    const parentProjectSection = task.parent_task_id ? tasks.find(t => t.id === task.parent_task_id)?.initiative_id ?? null : undefined;
    if (parentProjectSection !== undefined) task = { ...task, initiative_id: parentProjectSection };
    const optimistic: Task = {
      ...task,
      id: optimisticId,
      assignee_ids: assigneeIds,
      comments: task.comments || [],
      acceptance_criteria: task.acceptance_criteria || [],
      blocked_by_ids: task.blocked_by_ids || [],
      created_at: now,
      updated_at: now,
    };

    setTasks(prev => [optimistic, ...prev]);
    if (skipSupabase) return optimistic;

    try {
      const newTask = await insertTask(
        supabase,
        { ...task, created_by: teamMemberId },
        assigneeIds,
        (task.acceptance_criteria || []).map(c => c.criterion),
        task.blocked_by_ids || []
      );
      setTasks(prev => prev.map(t => t.id === optimisticId ? newTask : t));
      kickWorkWebhooks();
      const project = projects.find(p => p.id === task.project_id);
      // A subtask is news on its parent, not a new task in the project.
      const parent = task.parent_task_id ? tasks.find(t => t.id === task.parent_task_id) : undefined;
      if (parent) {
        notify(allMemberIds(), `"${parent.title}" was updated`, `${actorName()} added a subtask${placeOf(parent).where}.`, `/projects/${parent.project_id}`, 'task', parent.id, 'task_subtasks');
        return newTask;
      }
      const place = placeOf(newTask);
      const truncTitle = newTask.title.length > 50 ? newTask.title.slice(0, 50) + '...' : newTask.title;
      notify(allMemberIds(), `New task: "${newTask.title}"`, `${actorName()} created a task${place.where}.`, `/projects/${task.project_id}`, 'task', newTask.id, 'task_created', {
        subject: `New task${project ? ` in ${project.name}` : ''}: ${truncTitle}`,
        details: [
          ...place.rows,
          { label: 'Task', value: newTask.title },
          { label: 'Created by', value: actorName() },
        ],
      });
      return newTask;
    } catch {
      setTasks(prev => prev.filter(t => t.id !== optimisticId));
      toast('error', 'Failed to create task');
      return null;
    }
  };

  const updateTask = async (id: string, updates: Partial<Task>, options?: TaskWriteOptions): Promise<boolean> => {
    const prev = tasks;
    const existingTask = tasks.find(t => t.id === id);
    if (updates.blocked_by_ids && wouldBlockItself(id, updates.blocked_by_ids, tasks)) {
      if (!options?.silent) toast('error', 'That would create a dependency loop. Choose a different task.');
      return false;
    }
    const start = updates.start_date === undefined ? existingTask?.start_date : updates.start_date;
    const due = updates.due_date === undefined ? existingTask?.due_date : updates.due_date;
    if (start && due && start > due && ('start_date' in updates || 'due_date' in updates)) {
      if (!options?.silent) toast('error', 'The due date is before the start date.');
      return false;
    }
    // Reorder-only updates are cosmetic; keep updated_at meaningful
    const reorderOnly = Object.keys(updates).every(k => k === 'sort_order');
    // Mirror the DB trigger: stamp completed_at when a task enters 'done',
    // clear it when it leaves
    // A parent's subtasks follow its section (the database does the same).
    const projectSectionChange = updates.initiative_id !== undefined && existingTask && !existingTask.parent_task_id
      ? updates.initiative_id ?? null : undefined;
    setTasks(t => t.map(task => {
      if (projectSectionChange !== undefined && task.parent_task_id === id) return { ...task, initiative_id: projectSectionChange };
      if (task.id !== id) return task;
      const now = new Date().toISOString();
      const next = { ...task, ...updates, updated_at: reorderOnly ? task.updated_at : now };
      if (updates.assignee_ids && task.reviewer_id && !updates.assignee_ids.includes(task.reviewer_id)) next.reviewer_id = null;
      if ('delay_note' in updates) next.delayed_since = updates.delay_note ? task.delayed_since ?? now : null;
      if ('start_date' in updates || 'due_date' in updates) {
        next.baseline_start = task.baseline_start ?? task.start_date ?? next.start_date;
        next.baseline_due = task.baseline_due ?? task.due_date ?? next.due_date;
      }
      if (updates.status) {
        if (updates.status === 'done' && task.status !== 'done') {
          next.completed_at = now;
          next.finished_on = updates.finished_on ?? toLocalDateString(profileTimeZone(team.find(m => m.id === teamMemberId)));
        } else if (updates.status !== 'done') { next.completed_at = null; next.finished_on = null; }
      }
      return next;
    }));
    // A step of work started from a template: what follows it moves with it.
    const settles = !!existingTask?.template_run_id && ['status', 'due_date', 'finished_on'].some(field => field in updates);
    if (skipSupabase) {
      if (settles) settleStepInDemo(existingTask, updates, options?.delay);
      return true;
    }

    try {
      await patchTask(supabase, id, updates, updates.assignee_ids, undefined, updates.blocked_by_ids);
      if (settles) void settleStep(existingTask, updates);
      if (!reorderOnly) kickWorkWebhooks();

      if (existingTask && !reorderOnly) {
        const project = projects.find(p => p.id === existingTask.project_id);
        const projectLink = `/projects/${existingTask.project_id}`;
        const place = placeOf({ ...existingTask, ...(projectSectionChange !== undefined ? { initiative_id: projectSectionChange } : {}) });

        if (updates.status && updates.status !== existingTask.status) {
          const statusLabel = updates.status.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase());
          const oldStatusLabel = existingTask.status.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase());
          const truncTitle = existingTask.title.length > 40 ? existingTask.title.slice(0, 40) + '...' : existingTask.title;
          notify(allMemberIds(), `"${existingTask.title}" moved to ${statusLabel}`, `${actorName()} updated the task status${place.where}.`, projectLink, 'task', id, 'task_status', {
            subject: `Task moved to ${statusLabel}: ${truncTitle}`,
            details: [
              ...place.rows,
              { label: 'Task', value: existingTask.title },
              { label: 'Status', value: `${oldStatusLabel} \u2192 ${statusLabel}` },
              { label: 'Updated by', value: actorName() },
            ],
          });
        } else if (updates.assignee_ids) {
          const newAssignees = updates.assignee_ids.filter(aid => !existingTask.assignee_ids.includes(aid));
          if (newAssignees.length > 0) {
            notify(allMemberIds(), `"${existingTask.title}" assignees changed`, `${actorName()} updated task assignments${place.where}.`, projectLink, 'task', id, 'task_assignments', {
              subject: `Task assignments updated${project ? ` in ${project.name}` : ''}`,
              details: [
                ...place.rows,
                { label: 'Task', value: existingTask.title },
                { label: 'Updated by', value: actorName() },
              ],
            });
          }
          notify(allMemberIds(), `"${existingTask.title}" was updated`, `${actorName()} updated the task${place.where}.`, projectLink, 'task', id, 'task_updates');
        } else {
          notify(allMemberIds(), `"${existingTask.title}" was updated`, `${actorName()} updated the task${place.where}.`, projectLink, 'task', id, 'task_updates');
        }
      }
      return true;
    } catch {
      setTasks(rollbackScope(prev, task => task.id === id || (projectSectionChange !== undefined && task.parent_task_id === id)));
      if (!options?.silent) toast('error', 'Failed to update task');
      return false;
    }
  };

  const reorderTasks = async (orders: { id: string; sort_order: number }[]) => {
    if (orders.length === 0) return;
    const prev = tasks;
    const orderById = new Map(orders.map(o => [o.id, o.sort_order]));
    setTasks(t => t.map(task =>
      orderById.has(task.id) ? { ...task, sort_order: orderById.get(task.id)! } : task
    ));
    if (skipSupabase) return;

    try {
      await reorderTasksQuery(supabase, orders);
    } catch (err) {
      setTasks(rollbackScope(prev, task => orderById.has(task.id)));
      toast('error', 'Failed to reorder tasks');
    }
  };

  const releaseTaskClaim = async (id: string): Promise<boolean> => {
    const prev = tasks;
    setTasks(t => t.map(task => task.id === id ? { ...task, claimed_by: null, claimed_at: null, claim_expires_at: null } : task));
    if (skipSupabase) return true;
    try {
      const response = await fetch(`/api/workspace/tasks/${encodeURIComponent(id)}/claim`, { method: 'DELETE' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Failed to release the claim');
      // A claim that had assigned the task takes that assignment with it.
      const released = payload.data as { unassigned?: boolean; released_from?: { member_id?: string } } | undefined;
      const unassignedId = released?.unassigned ? released.released_from?.member_id : undefined;
      if (unassignedId) {
        setTasks(t => t.map(task => task.id === id ? { ...task, assignee_ids: task.assignee_ids.filter(m => m !== unassignedId) } : task));
      }
      return true;
    } catch (err) {
      setTasks(rollbackScope(prev, task => task.id === id));
      toast('error', err instanceof Error ? err.message : 'Failed to release the claim');
      return false;
    }
  };

  const applyTaskMove = (id: string, projectId: string, removedMemberIds: string[] = []) => {
    const leaving = new Set(removedMemberIds);
    setTasks(t => t.map(task => {
      if (task.id !== id && task.parent_task_id !== id) return task;
      // Its goal and section were the old project's (the database clears them too).
      const moved = { ...task, project_id: projectId, project_goal_id: null, initiative_id: null };
      if (!leaving.size) return moved;
      return {
        ...moved,
        assignee_ids: task.assignee_ids.filter(m => !leaving.has(m)),
        ...(task.claimed_by && leaving.has(task.claimed_by) ? { claimed_by: null, claimed_at: null, claim_expires_at: null } : {}),
      };
    }));
  };

  const deleteTask = async (id: string, options?: TaskWriteOptions): Promise<boolean> => {
    const prev = tasks;
    const deletedTask = tasks.find(t => t.id === id);
    // Its subtasks go out of reach with it (they come back with a restore).
    const goesWithIt = (task: Task) => task.id === id || task.parent_task_id === id;
    setTasks(t => t.filter(task => !goesWithIt(task)));
    if (skipSupabase) {
      const parent = deletedTask?.parent_task_id ? prev.find(t => t.id === deletedTask.parent_task_id) : undefined;
      trashInDemo('tasks', id, deletedTask?.title ?? 'Task', parent ? `Subtask of ${parent.title}` : projectName(deletedTask?.project_id), deletedTask?.project_id ?? null,
        () => setTasks(putBackRows(prev.filter(goesWithIt))), parent ? { type: 'tasks', id: parent.id } : undefined);
      return true;
    }

    try {
      await removeTask(supabase, id);
      kickWorkWebhooks();
      if (deletedTask) {
        notify(allMemberIds(), `Task "${deletedTask.title}" was moved to Trash`, `${actorName()} moved a task${placeOf(deletedTask).where} to Trash.`, deletedTask.project_id ? `/projects/${deletedTask.project_id}` : null, 'task', id, 'task_deleted');
      }
      // Its reminders and time-entry links leave the screen with it.
      (TRASH_SIDE_SLICES.tasks ?? []).forEach(slice => { void refreshSlice(slice); });
      return true;
    } catch (err) {
      setTasks(rollbackScope(prev, goesWithIt));
      if (!options?.silent) toast('error', trashFailure(err, 'Failed to delete task'));
      return false;
    }
  };

  // Subtasks: a subtask is a task with a parent, so the task list holds them.
  const subtaskMap = useMemo(() => subtasksByParent(tasks), [tasks]);
  const taskById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const getSubtasks = (taskId: string) => subtaskMap.get(taskId) ?? [];
  const addSubtask = async (parentId: string, title: string): Promise<Task | null> => {
    const parent = tasks.find(t => t.id === parentId);
    if (!parent) return null;
    const siblings = subtaskMap.get(parentId) ?? [];
    return addTask({
      project_id: parent.project_id,
      parent_task_id: parent.id,
      sort_order: siblings.reduce((max, sibling) => Math.max(max, (sibling.sort_order ?? 0) + 1), 0),
      title,
      description: '',
      status: 'todo',
      priority: 'medium',
      assignee_ids: [],
      due_date: null,
      tags: [],
      comments: [],
      acceptance_criteria: [],
      blocked_by_ids: [],
    });
  };
  const setTaskParent = async (taskId: string, parentId: string | null): Promise<boolean> => {
    const prev = tasks;
    const task = tasks.find(t => t.id === taskId);
    const parent = parentId ? tasks.find(t => t.id === parentId) : undefined;
    if (!task || (parentId && !parent) || task.parent_task_id === parentId) return false;
    // The database's rules, said before the round trip (and all there is in demo mode).
    const refusal = !parent ? null
      : parent.id === task.id ? 'A task cannot be its own subtask.'
      : parent.parent_task_id ? `Subtasks go one level deep: "${parent.title}" is itself a subtask.`
      : (subtaskMap.get(task.id)?.length ?? 0) > 0 ? 'It has subtasks of its own. Make them top-level or move them first.'
      : null;
    if (refusal) {
      toast('error', refusal);
      return false;
    }
    // Last among its new siblings.
    const siblings = parent
      ? subtaskMap.get(parent.id) ?? []
      : tasks.filter(t => !t.parent_task_id && t.project_id === task.project_id && t.status === task.status);
    const sortOrder = siblings.reduce((max, sibling) => Math.max(max, (sibling.sort_order ?? 0) + 1), 0);
    const moved = parent && parent.project_id !== task.project_id;
    setTasks(current => current.map(row => row.id !== taskId ? row : {
      ...row,
      parent_task_id: parentId,
      project_id: parent?.project_id ?? row.project_id,
      ...(moved ? { project_goal_id: parent.project_goal_id ?? null } : {}),
      // Under a parent it takes the parent's section; made top-level it keeps its own.
      ...(parent ? { initiative_id: parent.initiative_id ?? null } : {}),
      sort_order: sortOrder,
      updated_at: new Date().toISOString(),
    }));
    if (skipSupabase) return true;

    try {
      const response = await fetch(`/api/workspace/tasks/${taskId}/parent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parent_task_id: parentId }),
      });
      const payload = await response.json().catch(() => null) as { data?: Partial<Task>; error?: string } | null;
      if (!response.ok || !payload?.data) throw new Error(payload?.error || 'Could not move the task');
      const saved = payload.data;
      setTasks(current => current.map(row => row.id !== taskId ? row : {
        ...row,
        parent_task_id: saved.parent_task_id ?? null,
        project_id: saved.project_id ?? row.project_id,
        project_goal_id: saved.project_goal_id ?? null,
        ...(saved.initiative_id !== undefined ? { initiative_id: saved.initiative_id ?? null } : {}),
        sort_order: saved.sort_order ?? row.sort_order,
        updated_at: saved.updated_at ?? row.updated_at,
      }));
      return true;
    } catch (err) {
      setTasks(rollbackScope(prev, row => row.id === taskId));
      toast('error', err instanceof Error ? err.message : 'Could not move the task');
      return false;
    }
  };

  // The demo has no server: a use makes its tasks here, as a demo task is
  // made, from the same plan the server follows.
  const runTemplateInDemo = (templateId: string, input: RunTaskTemplateInput): TaskTemplateRunResult<Task> => {
    const template = demoTemplateNow(templateId);
    if (!template) throw new Error('This template is not in the demo.');
    const projectId = template.project_id ?? input.project_id;
    if (!projectId) throw new Error('Pick the project the tasks go in.');
    const today = toLocalDateString(profileTimeZone(team.find(m => m.id === teamMemberId)));
    const keyDateList = keyDatesOf(template.key_dates);
    const keyDates: Record<string, string> = { ...(input.key_dates ?? {}) };
    if (keyDateList.some(k => k.key === 'start')) keyDates.start = keyDates.start ?? input.start_date ?? today;
    const startDate = keyDates.start ?? keyDates[keyDateList[0].key] ?? today;
    // Roles: the run's map ("runner" is you), else the template's default member.
    const roleMembers: Record<string, string> = {};
    for (const role of template.roles ?? []) {
      const asked = input.roles && Object.prototype.hasOwnProperty.call(input.roles, role.key) ? input.roles[role.key] : undefined;
      const member = asked === undefined ? role.default_member_id ?? null : asked === RUNNER ? teamMemberId ?? null : asked;
      if (member) roleMembers[role.key] = member;
    }
    const { dates, errors: leadErrors } = runDatesOf(template, input.inputs, projectDays(projects.find(p => p.id === projectId)?.schedule_calendar, peekRead(workspaceDaysRead(true))?.calendar));
    const asks = input.initiative ?? {};
    const owner = !input.create_initiative || asks.owner_group_id ? null
      : asks.owner_role ? roleMembers[asks.owner_role] ?? null : asks.owner_member_id ?? roleMembers[ownerRoleOf(template.roles)?.key ?? ''] ?? teamMemberId ?? null;
    const items = assignTemplateKeys(template.items);
    const starts = localStarts(items, input.steps);
    const { plan, finish, target } = planStart(items, keyDateList, {
      keyDates, values: input.values ?? {}, runnerId: teamMemberId ?? null, roleMembers, ...dates, starts, owner,
    });
    const problems = [...leadErrors, ...plannedDateIssues(plan)];
    if (problems.length) throw new Error(problems[0].message);
    if (input.initiative_id && (input.create_initiative || !demoProjectSections.some(section =>
      section.id === input.initiative_id && section.project_id === projectId && section.status !== 'done'))) {
      throw new Error('Choose one open section in this project.');
    }
    const now = new Date().toISOString();
    // The section the run makes, when asked: named from the run, targeting the main key date.
    let initiative: TaskTemplateRunResult<Task>['initiative'] = null;
    if (input.create_initiative) {
      const shown = Object.values(input.values ?? {}).filter(Boolean);
      const row = {
        id: clientUuid(), project_id: projectId,
        name: (asks.name ?? (shown.length ? `${template.name}: ${shown.join(', ')}` : template.name)).slice(0, 120),
        description: template.description, owner_member_id: owner, owner_group_id: asks.owner_group_id ?? null,
        status: 'active' as const, health: null, start_date: Object.values(keyDates).sort()[0] ?? null, target_date: target,
        sort_order: demoProjectSections.filter(i => i.project_id === projectId).length, created_by: teamMemberId ?? null, created_at: now, updated_at: now,
      };
      demoProjectSections.push(row);
      initiative = {
        id: row.id, project_id: projectId, name: row.name, status: row.status, start_date: row.start_date, target_date: row.target_date,
        owner_member_id: row.owner_member_id, owner_group_id: row.owner_group_id,
      };
      invalidateTables(['initiatives']);
    }
    const runId = clientUuid();
    const make = (task: Omit<PlannedTask, 'subtasks'>, parentId: string | null, order: number): Task => {
      const finishedOn = starts.get(task.key as string)?.finished_on ?? null;
      return {
      id: clientUuid(),
      project_id: projectId,
      ...(parentId ? { parent_task_id: parentId, sort_order: order } : {}),
      title: task.title,
      description: task.description,
      status: finishedOn ? 'done' : 'todo',
      finished_on: finishedOn,
      completed_at: finishedOn ? `${finishedOn}T12:00:00Z` : null,
      template_run_id: runId,
      priority: task.priority,
      due_date: task.due_date,
      start_date: task.start_date ?? null,
      buffer_days: task.buffer_days ?? 0,
      milestone: task.milestone ?? false,
      tags: task.tags,
      assignee_ids: task.assignee_id ? [task.assignee_id] : [],
      comments: [],
      acceptance_criteria: [],
      blocked_by_ids: [],
      initiative_id: initiative?.id ?? input.initiative_id ?? null,
      created_by: teamMemberId,
      created_at: now,
      updated_at: now,
      } as Task;
    };
    const made: Task[] = [];
    const links: { task_id: string; item_key: string; planned_due_date: string | null; planned_start_date: string | null }[] = [];
    const parents = plan.map(task => make(task, null, 0));
    const parentIds = new Map(plan.map((task, i) => [task.key, parents[i].id]));
    for (const [index, task] of plan.entries()) {
      const parent = parents[index];
      parent.blocked_by_ids = (task.depends_on ?? []).flatMap(key => parentIds.get(key) ?? []);
      const kids = task.subtasks.map((subtask, i) => make(subtask, parent.id, i));
      made.push(parent, ...kids);
      const link = (step: Omit<PlannedTask, 'subtasks'>, id: string) => ({
        task_id: id, item_key: step.key as string, planned_start_date: step.start_date ?? null,
        // The date the template gives it, where someone gave it another.
        planned_due_date: starts.get(step.key as string)?.due_date ? step.dated?.rule_date ?? null : step.due_date,
      });
      links.push(link(task, parent.id), ...task.subtasks.map((subtask, i) => link(subtask, kids[i].id)));
    }
    const skipped = new Set(links.filter(link => starts.get(link.item_key)?.skipped).map(link => link.task_id));
    setTasks(prev => [...made.filter(task => !skipped.has(task.id)), ...prev]);
    const project = projects.find(p => p.id === projectId);
    const runName = initiative?.name ?? [template.name, ...Object.values(input.values ?? {}).filter(Boolean)].join(' · ').slice(0, 120);
    const scheduleDates = keyDateList.filter(k => keyDates[k.key]).map(k => ({
      key: k.key, label: k.label, date: keyDates[k.key], main: k.key === mainKeyDate(keyDateList).key,
    }));
    demoProjectSectionTemplateRuns.push({
      initiative_id: initiative?.id ?? null,
      project_id: projectId,
      template_version: template.version,
      run_name: runName,
      values: input.values ?? {},
      role_members: roleMembers,
      tasks: links,
      run: {
        run_id: runId, template_id: template.id, template_name: template.name, run_by_name: actorName(), created_at: now,
        key_dates: scheduleDates,
      },
      dates,
      original_finish: finish,
      trashed: made.filter(task => skipped.has(task.id)),
    });
    invalidateTables(['task_template_runs']);
    return {
      run: {
        id: runId, template_id: template.id, template_version: template.version, template_name: template.name,
        project_id: projectId, project_name: project?.name ?? null, run_by: teamMemberId ?? null, run_by_name: actorName(),
        via: 'app', schedule_id: null, start_date: startDate, values: input.values ?? {}, task_ids: made.filter(t => !skipped.has(t.id)).map(t => t.id), created_at: now,
        key_dates: keyDates, inputs: dates.inputValues, role_members: roleMembers, initiative_id: initiative?.id ?? null, run_name: runName, schedule_dates: scheduleDates,
      },
      tasks: made.filter(t => !skipped.has(t.id)),
      notes: [],
      initiative,
    };
  };

  // Task templates: the server creates every task (and records the run);
  // they show here at once, and the team hears about it in one notification.
  const runTaskTemplate = async (templateId: string, input: RunTaskTemplateInput, requestKey?: string): Promise<TaskTemplateRunResult<Task>> => {
    if (skipSupabase) return runTemplateInDemo(templateId, input);
    const result = await workspaceApi<TaskTemplateRunResult<Task>>(`/api/workspace/task-templates/${encodeURIComponent(templateId)}/run`, {
      method: 'POST',
      body: input,
      idempotencyKey: requestKey,
    });
    setTasks(prev => {
      const known = new Set(prev.map(t => t.id));
      return [...result.tasks.filter(t => !known.has(t.id)), ...prev];
    });
    invalidateTables(['task_template_runs']);
    // A run that made a section: the project's Sections tab and its page read it fresh.
    if (result.initiative) invalidateTables(['initiatives']);
    kickWorkWebhooks();
    const project = projects.find(p => p.id === result.run.project_id);
    const count = result.tasks.length;
    const where = project ? ` in ${project.name}` : '';
    // Whoever got steps already heard which ones are theirs.
    const told = new Set(result.tasks.flatMap(t => t.assignee_ids));
    notify(allMemberIds().filter(id => !told.has(id)), `New tasks from "${result.run.template_name}"`, `${actorName()} used a template${where}: ${count} ${count === 1 ? 'task' : 'tasks'}.`,
      `/projects/${result.run.project_id}`, 'project', result.run.project_id, 'task_created', {
        subject: `${count} new ${count === 1 ? 'task' : 'tasks'}${where}: ${result.run.template_name}`.slice(0, 120),
        details: [
          ...(project ? [{ label: 'Project', value: project.name }] : []),
          { label: 'Template', value: result.run.template_name.slice(0, 200) },
          { label: 'Tasks', value: String(count) },
          { label: 'Used by', value: actorName() },
        ],
      });
    return result;
  };

  // Work started from a template (lib/template-run). The server works a change
  // out and writes it; its dates show here at once, and live sync follows.
  const showMoves = (moves: readonly TemplateRunMove[]) => {
    if (!moves.length) return;
    const to = new Map(moves.map(move => [move.task_id, move]));
    setTasks(prev => prev.map(task => {
      const move = to.get(task.id);
      return move ? { ...task, due_date: move.to, start_date: move.start_to } : task;
    }));
  };
  const RUN_TABLES = ['task_template_runs', 'task_template_run_changes', 'initiatives', 'task_schedule_events', 'task_delays'];
  const demoCalendarOf = (projectId: string) => projectDays(projects.find(p => p.id === projectId)?.schedule_calendar, peekRead(workspaceDaysRead(true))?.calendar);
  const demoRunContext = (entry: DemoRunEntry, rows: readonly Task[]): DemoRunContext => {
    const section = demoProjectSections.find(s => s.id === entry.initiative_id) ?? null;
    const project = projects.find(p => p.id === entry.project_id);
    return {
      tasks: rows, template: demoTemplateAt(entry.run.template_id, entry.template_version)!, section, projectName: project?.name ?? null,
      calendar: demoCalendarOf(entry.project_id), nameOf: id => team.find(m => m.id === id)?.name ?? null,
      me: teamMemberId ?? null, today: toLocalDateString(profileTimeZone(team.find(m => m.id === teamMemberId))),
    };
  };
  const demoRun = (runId: string) => {
    const entry = demoProjectSectionTemplateRuns.find(e => e.run.run_id === runId);
    if (!entry) throw new Error('This is not in the demo.');
    return entry;
  };
  const writeDemoRun = (entry: DemoRunEntry, written: ReturnType<typeof demoChangeRun>) => {
    if (!written.apply) return;
    setTasks(written.apply);
    const section = demoProjectSections.find(s => s.id === entry.initiative_id);
    if (section && written.section) Object.assign(section, written.section);
    invalidateTables(RUN_TABLES);
  };
  const askWhy = (task: Task, updates: Partial<Task>, answer: SettleAnswer | null) => {
    const done = (updates.status ?? task.status) === 'done';
    const due = (updates.due_date === undefined ? task.due_date : updates.due_date)?.slice(0, 10) ?? null;
    setDateQuestions(was => afterEdit(was, { task_id: task.id, title: updates.title ?? task.title, run_id: task.template_run_id!, due_date: done ? null : due }, answer));
  };
  const settleStepInDemo = (task: Task, updates: Partial<Task>, delay?: DelayInput) => {
    const entry = demoProjectSectionTemplateRuns.find(e => e.run.run_id === task.template_run_id);
    if (!entry) return;
    const context = demoRunContext(entry, tasks);
    const done = (updates.status ?? task.status) === 'done';
    const finished = updates.finished_on ?? (task.status === 'done' ? task.finished_on : null) ?? context.today;
    // As it will be once the edit lands, except for what the change itself works out.
    const rows = tasks.map(t => (t.id === task.id ? { ...t, ...updates, finished_on: done ? finished : null } : t));
    try {
      const written = demoChangeRun(entry, { ...context, tasks: rows }, { steps: [done ? { step: task.id, finished_on: finished } : { step: task.id, due_date: updates.due_date === undefined ? task.due_date : updates.due_date }] }, 'finished', delay);
      writeDemoRun(entry, written);
      // With the workspace asking every time: only an edit that made it later.
      const later = done || (!!task.due_date && !!updates.due_date && updates.due_date > task.due_date);
      askWhy(task, updates, written.result.needs_reason && !later && !written.result.waiting.length ? null : written.result);
      const others = written.result.moved.filter(move => move.task_id !== task.id).length;
      if (others) sayMoved(entry.run.run_id, others, written.result.change_id);
    } catch { /* A date the template would not take was the person's to give. */ }
    invalidateTables(RUN_TABLES);
  };
  /** Other steps' dates followed: said once, with the way back. */
  const sayMoved = (runId: string, moved: number, changeId: string | null) => {
    sayRunChange(`${moved} ${moved === 1 ? 'date' : 'dates'} moved with it`, changeId ? () => {
      void undoTemplateRunChange(runId, changeId).catch(error => { toast('error', error instanceof Error ? error.message : 'Could not undo that'); });
    } : null);
  };
  const settlePath = (runId: string) => `/api/workspace/task-templates/runs/${encodeURIComponent(runId)}/settle`;
  const settleStep = async (task: Task, updates: Partial<Task>) => {
    const runId = task.template_run_id!;
    const turn = (latestSettle.current.get(task.id) ?? 0) + 1;
    latestSettle.current.set(task.id, turn);
    try {
      const moved = await workspaceApi<SettleAnswer | null>(settlePath(runId), { method: 'POST', body: { task_id: task.id, ...(updates.due_date !== undefined ? { due_from: task.due_date?.slice(0, 10) ?? null } : {}) } });
      if (latestSettle.current.get(task.id) === turn) askWhy(task, updates, moved);
      if (moved) showMoves(moved.moved);
      if (moved?.moved.length) sayMoved(runId, moved.moved.length, moved.change_id);
    } catch { /* The edit itself is saved; what follows shows under Dates to update. */ }
    invalidateTables(RUN_TABLES);
  };
  const changeTemplateRun = async (runId: string, input: ChangeTemplateRunInput): Promise<TemplateRunChangeResult> => {
    if (skipSupabase) {
      const entry = demoRun(runId);
      const written = demoChangeRun(entry, demoRunContext(entry, tasks), input);
      writeDemoRun(entry, written);
      return written.result;
    }
    const result = await workspaceApi<TemplateRunChangeResult>(`/api/workspace/task-templates/runs/${encodeURIComponent(runId)}/change`, { method: 'POST', body: input });
    if (input.dry_run) return result;
    showMoves(result.moved);
    kickWorkWebhooks();
    invalidateTables(RUN_TABLES);
    // Steps left out or back, people and finishes: read the tasks again.
    if (result.skipped.length || result.restored.length || result.assigned.length || result.finished.length || input.date_rules?.length) await refreshSlice('tasks');
    return result;
  };
  const undoTemplateRunChange = async (runId: string, changeId: string): Promise<void> => {
    if (skipSupabase) {
      const entry = demoRun(runId);
      setTasks(demoUndoRun(entry, demoRunContext(entry, tasks), changeId));
    } else {
      await workspaceApi(`/api/workspace/task-templates/runs/${encodeURIComponent(runId)}/changes/${encodeURIComponent(changeId)}/undo`, { method: 'POST', body: {} });
      kickWorkWebhooks();
      await refreshSlice('tasks');
    }
    invalidateTables(RUN_TABLES);
  };

  // Why work is late (lib/task-delays).
  const demoDelayContext = (runId: string | null | undefined) => {
    const entry = runId ? demoProjectSectionTemplateRuns.find(e => e.run.run_id === runId) : null;
    return {
      nameOf: (id: string) => team.find(m => m.id === id)?.name ?? null, me: teamMemberId ?? null,
      roles: entry ? demoTemplateAt(entry.run.template_id, entry.template_version)?.roles : undefined, roleMembers: entry?.role_members,
    };
  };
  const explainTemplateRunChange = async (runId: string, changeId: string, delay: DelayInput): Promise<TaskDelay | null> => {
    let saved: TaskDelay | null = null;
    if (skipSupabase) {
      const said = demoChangeDelay(changeId);
      const change = demoRun(runId).changes?.find(made => made.entry.id === changeId)?.entry;
      if (said) saved = demoCorrectDelay(said.id, delay, demoDelayContext(runId));
      else if (change?.late) saved = demoDelay(delay, demoDelayContext(runId), { ...change.late, run_id: runId, change_id: changeId });
    } else {
      saved = (await workspaceApi<{ delay: TaskDelay | null }>(`/api/workspace/task-templates/runs/${encodeURIComponent(runId)}/changes/${encodeURIComponent(changeId)}/delay`, { method: 'PUT', body: delay })).delay;
      kickWorkWebhooks();
    }
    invalidateTables(RUN_TABLES);
    return saved;
  };
  const explainInDemo = (entry: DemoRunEntry, task: Task, delay: DelayInput): boolean => {
    const done = task.status === 'done';
    if (done && !task.finished_on) return false;
    const written = demoChangeRun(entry, demoRunContext(entry, tasks), { steps: [done ? { step: task.id, finished_on: task.finished_on! } : { step: task.id, due_date: task.due_date }] }, 'finished', delay);
    writeDemoRun(entry, written);
    if (written.apply) return true;
    const made = entry.changes?.find(change => change.entry.late?.task_id === task.id && !change.entry.undone && !demoChangeDelay(change.entry.id))?.entry;
    if (!made?.late) return false;
    demoDelay(delay, demoDelayContext(entry.run.run_id), { ...made.late, run_id: entry.run.run_id, change_id: made.id });
    return true;
  };
  const reportTaskDelay = async (taskId: string, delay: DelayInput, dueDate?: string | null): Promise<void> => {
    if (skipSupabase) {
      const task = tasks.find(t => t.id === taskId);
      if (!task) throw new Error('This is not in the demo.');
      const waits = task.status === 'done' || dueDate === task.due_date?.slice(0, 10);
      // Saved before anyone said why: now what waited moves, or the change it made already is explained.
      const waited = waits && task.template_run_id ? explainInDemo(demoRun(task.template_run_id), task, delay) : false;
      if (waited) { /* Said with that change. */ }
      else if (dueDate && !waits && task.template_run_id) await changeTemplateRun(task.template_run_id, { steps: [{ step: taskId, due_date: dueDate }], delay });
      else {
        const said = demoDelay(delay, demoDelayContext(task.template_run_id), { task_id: taskId, from: task.due_date, to: dueDate ?? null, days: task.due_date && dueDate ? workingDaysBetween(task.due_date.slice(0, 10), dueDate, demoCalendarOf(task.project_id) ?? MONDAY_TO_FRIDAY) : null, run_id: task.template_run_id ?? null, change_id: null });
        setTasks(prev => prev.map(t => (t.id === taskId ? { ...t, ...(dueDate ? { due_date: dueDate, delayed_since: null } : { delayed_since: t.delayed_since ?? said.created_at }) } : t)));
      }
    } else {
      const result = await workspaceApi<{ due_date: string | null; template_change: { moved: TemplateRunMove[] } | null }>(`/api/workspace/tasks/${encodeURIComponent(taskId)}/delays`, { method: 'POST', body: { ...delay, ...(dueDate ? { due_date: dueDate } : {}) } });
      if (result.template_change) showMoves(result.template_change.moved);
      kickWorkWebhooks();
      await refreshSlice('tasks');
    }
    invalidateTables(RUN_TABLES);
  };
  const answerDateQuestions = async (delay: DelayInput): Promise<void> => {
    for (const question of dateQuestions) {
      try {
        await reportTaskDelay(question.task_id, delay, question.due_date);
      } catch (error) {
        // The one before it moved the same dates already.
        const reason = error instanceof WorkspaceApiError ? (error.details as { reason?: string } | null)?.reason : null;
        if (reason !== 'nothing_later') throw error;
      }
      setDateQuestions(was => was.filter(other => other.task_id !== question.task_id));
    }
  };
  const leaveDatesWaiting = () => {
    setDateQuestions([]);
    if (skipSupabase) return;
    for (const { run_id, task_id } of oneEachRun(dateQuestions)) {
      // They also show under Dates to update, so nothing is lost when this fails.
      void workspaceApi(settlePath(run_id), { method: 'POST', body: { task_id, tell_owner: true } }).catch(() => {});
    }
  };
  const correctDelay = async (delayId: string, delay: DelayInput): Promise<void> => {
    if (skipSupabase) demoCorrectDelay(delayId, delay, demoDelayContext(null));
    else {
      await workspaceApi(`/api/workspace/delays/${encodeURIComponent(delayId)}/correct`, { method: 'POST', body: delay });
      kickWorkWebhooks();
    }
    invalidateTables(RUN_TABLES);
  };

  // Acceptance criteria
  const addCriterion = async (taskId: string, criterion: string) => {
    const optimisticId = clientUuid();
    const optimistic: AcceptanceCriterion = { id: optimisticId, task_id: taskId, criterion, satisfied: false, sort_order: 999 };

    setTasks(prev => prev.map(t =>
      t.id === taskId
        ? { ...t, acceptance_criteria: [...t.acceptance_criteria, optimistic], updated_at: new Date().toISOString() }
        : t
    ));
    if (skipSupabase) return;

    try {
      const newCriterion = await insertAcceptanceCriterion(supabase, taskId, criterion);
      setTasks(prev => prev.map(t =>
        t.id === taskId
          ? { ...t, acceptance_criteria: t.acceptance_criteria.map(c => c.id === optimisticId ? newCriterion : c) }
          : t
      ));

      const task = tasks.find(t => t.id === taskId);
      if (task) {
        notify(allMemberIds(), `"${task.title}" was updated`, `${actorName()} added an acceptance criterion${placeOf(task).where}.`, `/projects/${task.project_id}`, 'task', taskId, 'task_updates');
      }
    } catch (err) {
      setTasks(prev => prev.map(t =>
        t.id === taskId
          ? { ...t, acceptance_criteria: t.acceptance_criteria.filter(c => c.id !== optimisticId) }
          : t
      ));
      toast('error', 'Failed to add acceptance criterion');
    }
  };

  const toggleCriterion = async (taskId: string, criterionId: string) => {
    const task = tasks.find(t => t.id === taskId);
    const criterion = task?.acceptance_criteria.find(c => c.id === criterionId);
    if (!criterion) return;

    const newSatisfied = !criterion.satisfied;

    setTasks(prev => prev.map(t =>
      t.id === taskId
        ? {
            ...t,
            acceptance_criteria: t.acceptance_criteria.map(c => c.id === criterionId ? { ...c, satisfied: newSatisfied } : c),
            updated_at: new Date().toISOString(),
          }
        : t
    ));
    if (skipSupabase) return;

    try {
      await patchAcceptanceCriterion(supabase, criterionId, { satisfied: newSatisfied });
    } catch (err) {
      setTasks(prev => prev.map(t =>
        t.id === taskId
          ? {
              ...t,
              acceptance_criteria: t.acceptance_criteria.map(c => c.id === criterionId ? { ...c, satisfied: !newSatisfied } : c),
            }
          : t
      ));
      toast('error', 'Failed to update acceptance criterion');
    }
  };

  const updateCriterion = async (taskId: string, criterionId: string, criterion: string) => {
    const prev = tasks;
    setTasks(t => t.map(task =>
      task.id === taskId
        ? { ...task, acceptance_criteria: task.acceptance_criteria.map(c => c.id === criterionId ? { ...c, criterion } : c), updated_at: new Date().toISOString() }
        : task
    ));
    if (skipSupabase) return;

    try {
      await patchAcceptanceCriterion(supabase, criterionId, { criterion });
    } catch (err) {
      setTasks(rollbackScope(prev, task => task.id === taskId));
      toast('error', 'Failed to update acceptance criterion');
    }
  };

  const deleteCriterion = async (taskId: string, criterionId: string) => {
    const prev = tasks;
    setTasks(t => t.map(task =>
      task.id === taskId
        ? { ...task, acceptance_criteria: task.acceptance_criteria.filter(c => c.id !== criterionId), updated_at: new Date().toISOString() }
        : task
    ));
    if (skipSupabase) return;

    try {
      await removeAcceptanceCriterion(supabase, criterionId);
    } catch (err) {
      setTasks(rollbackScope(prev, task => task.id === taskId));
      toast('error', 'Failed to delete acceptance criterion');
    }
  };

  // Comments
  const addComment = async (taskId: string, text: string, userId: string): Promise<boolean> => {
    const optimisticId = clientUuid();
    const optimistic: Comment = { id: optimisticId, task_id: taskId, user_id: userId, text, created_at: new Date().toISOString() };

    setTasks(prev => prev.map(t =>
      t.id === taskId
        ? { ...t, comments: [...t.comments, optimistic], updated_at: new Date().toISOString() }
        : t
    ));
    if (skipSupabase) return true;

    // One call through the outbox: saved in this browser first and sent once
    // (Idempotency-Key), so leaving the task mid-send loses nothing. The
    // server tells the team and kicks webhooks after it answers.
    const outcome = await enqueue({
      kind: 'task-comment', action: 'add', targets: [optimisticId], url: `/api/workspace/tasks/${taskId}/comments`,
      body: { text }, tables: ['task_comments'], label: 'Comment', silent: true,
    }).result;
    if (outcome.status === 'done' && (outcome.data as Comment | null)?.id) {
      const newComment = outcome.data as Comment;
      setTasks(prev => prev.map(t =>
        t.id === taskId
          ? { ...t, comments: t.comments.some(c => c.id === newComment.id)
            ? t.comments.filter(c => c.id !== optimisticId)
            : t.comments.map(c => c.id === optimisticId ? newComment : c) }
          : t
      ));
      return true;
    }
    setTasks(prev => prev.map(t =>
      t.id === taskId
        ? { ...t, comments: t.comments.filter(c => c.id !== optimisticId) }
        : t
    ));
    toast('error', outcome.status === 'failed' ? `Comment not saved: ${outcome.message}` : 'Failed to add comment');
    return false;
  };

  const updateComment = async (taskId: string, commentId: string, text: string) => {
    const prev = tasks;
    setTasks(t => t.map(task =>
      task.id === taskId
        ? { ...task, comments: task.comments.map(c => c.id === commentId ? { ...c, text } : c), updated_at: new Date().toISOString() }
        : task
    ));
    if (skipSupabase) return true;

    try {
      await patchComment(supabase, commentId, text);
      const task = tasks.find(t => t.id === taskId);
      if (task) {
        const preview = text.length > 60 ? text.slice(0, 60) + '...' : text;
        notify(allMemberIds(), `Comment edited on "${task.title}"`, `${actorName()}: "${preview}"`, `/projects/${task.project_id}`, 'task', taskId, 'task_comments');
      }
      return true;
    } catch (err) {
      setTasks(rollbackScope(prev, task => task.id === taskId));
      toast('error', 'Failed to update comment');
      return false;
    }
  };

  const deleteComment = async (taskId: string, commentId: string): Promise<boolean> => {
    const prev = tasks;
    setTasks(t => t.map(task =>
      task.id === taskId
        ? { ...task, comments: task.comments.filter(c => c.id !== commentId), updated_at: new Date().toISOString() }
        : task
    ));
    if (skipSupabase) {
      const parent = prev.find(t => t.id === taskId);
      trashInDemo('task_comments', commentId, (parent?.comments.find(c => c.id === commentId)?.text ?? 'Comment').slice(0, 120),
        parent?.title ?? null, parent?.project_id ?? null, () => putBackTaskChild(parent, 'comments', commentId),
        { type: 'tasks', id: taskId });
      return true;
    }

    try {
      await removeComment(supabase, commentId);
      const task = tasks.find(t => t.id === taskId);
      if (task) {
        notify(allMemberIds(), `Comment removed on "${task.title}"`, `${actorName()} moved a comment to Trash.`, `/projects/${task.project_id}`, 'task', taskId, 'task_comments');
      }
      return true;
    } catch (err) {
      setTasks(rollbackScope(prev, task => task.id === taskId));
      toast('error', 'Failed to delete comment');
      return false;
    }
  };

  // Team CRUD
  const addTeamMember = async (member: Omit<TeamMember, 'id'>) => {
    const optimisticId = clientUuid();
    const optimistic: TeamMember = { ...member, id: optimisticId };

    setTeam(prev => [...prev, optimistic]);
    if (skipSupabase) return;

    try {
      const newMember = await insertTeamMember(supabase, member);
      setTeam(prev => prev.map(m => m.id === optimisticId ? newMember : m));

      // Notify all existing team members
      notify(
        allMemberIds(),
        'New team member joined',
        `${member.name} was added to the team as ${member.role === 'admin' ? 'an admin' : `a ${member.role}`}.`,
        '/team', 'member', newMember.id,
        'team_members'
      );
    } catch (err) {
      setTeam(prev => prev.filter(m => m.id !== optimisticId));
      toast('error', 'Failed to add team member');
    }
  };

  const updateTeamMember = async (id: string, updates: Partial<TeamMember>): Promise<boolean> => {
    const prev = team;
    setTeam(t => t.map(m => m.id === id ? { ...m, ...updates } : m));
    if (skipSupabase) return true;

    try {
      const response = await fetch(`/api/workspace/team-members/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || 'Failed to update team member');
      }
      return true;
    } catch (err) {
      setTeam(rollbackScope(prev, m => m.id === id));
      toast('error', 'Failed to update team member');
      return false;
    }
  };

  const deleteTeamMember = async (id: string) => {
    const prev = team;
    const removedMember = team.find(m => m.id === id);
    // Members are suspended, never deleted: they keep their history.
    setTeam(t => t.map(m => (m.id === id ? { ...m, status: 'suspended' } : m)));
    if (skipSupabase) return;

    try {
      // The same route the Team page uses to suspend, with its permission checks.
      const response = await fetch(`/api/workspace/team-members/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'suspended' }),
      });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || 'Failed to remove team member');
      }
      if (removedMember) {
        notify(allMemberIds(), `${removedMember.name} was removed from the team`, `${actorName()} removed a team member.`, '/team', 'member', id, 'team_members');
      }
    } catch (err) {
      setTeam(rollbackScope(prev, m => m.id === id));
      toast('error', 'Failed to remove team member');
    }
  };

  const upsertLocalTeamMember = (member: TeamMember) => {
    setTeam(prev => {
      const idx = prev.findIndex(m => m.id === member.id);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = member;
        return updated;
      }
      return [...prev, member];
    });
    notify(
      allMemberIds(),
      'New team member joined',
      `${member.name} was added to the team as ${member.role === 'admin' ? 'an admin' : `a ${member.role}`}.`,
      '/team', 'member', member.id,
      'team_members'
    );
  };

  // Contact CRUD
  const addContact = async (contact: Omit<Contact, 'id' | 'created_at' | 'updated_at'>): Promise<Contact | undefined> => {
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const optimistic: Contact = {
      ...contact,
      id: optimisticId,
      created_at: now,
      updated_at: now,
    };

    setContacts(prev => [optimistic, ...prev]);
    if (skipSupabase) return optimistic;

    try {
      const newContact = await insertContact(supabase, { ...contact, created_by: teamMemberId });
      setContacts(prev => prev.map(c => c.id === optimisticId ? newContact : c));
      notify(allMemberIds(), `New contact: "${newContact.name}"`, `${actorName()} added a new contact.`, null, 'contact', newContact.id, 'contact_created');
      return newContact;
    } catch (err) {
      setContacts(prev => prev.filter(c => c.id !== optimisticId));
      toast('error', 'Failed to create contact');
      return undefined;
    }
  };

  const updateContact = async (id: string, updates: Partial<Contact>) => {
    const prev = contacts;
    const existingContact = contacts.find(c => c.id === id);
    setContacts(c => c.map(contact =>
      contact.id === id ? { ...contact, ...updates, updated_at: new Date().toISOString() } : contact
    ));
    if (skipSupabase) return true;

    try {
      await patchContact(supabase, id, updates);

      if (existingContact) {
        notify(allMemberIds(), `Contact "${existingContact.name}" was updated`, `${actorName()} updated the contact.`, null, 'contact', id, 'contact_updates');
      }
      return true;
    } catch (err) {
      setContacts(rollbackScope(prev, contact => contact.id === id));
      toast('error', 'Failed to update contact');
      return false;
    }
  };

  const deleteContact = async (id: string): Promise<boolean> => {
    const prev = contacts;
    const deletedContact = contacts.find(c => c.id === id);
    setContacts(c => c.filter(contact => contact.id !== id));
    if (skipSupabase) {
      trashInDemo('contacts', id, deletedContact?.name ?? 'Contact', null, null, () => setContacts(rollbackScope(prev, contact => contact.id === id)));
      return true;
    }

    try {
      await removeContact(supabase, id);
      if (deletedContact) {
        notify(allMemberIds(), `Contact "${deletedContact.name}" was moved to Trash`, `${actorName()} moved a contact to Trash.`, null, 'contact', id, 'contact_deleted');
      }
      return true;
    } catch (err) {
      setContacts(rollbackScope(prev, contact => contact.id === id));
      toast('error', 'Failed to delete contact');
      return false;
    }
  };

  // Contact email addresses
  const byPrimaryThenAge = (a: ContactEmail, b: ContactEmail) =>
    Number(b.is_primary) - Number(a.is_primary) || a.created_at.localeCompare(b.created_at);

  const getContactEmails = (contactId: string) =>
    contactEmails.filter(row => row.contact_id === contactId).sort(byPrimaryThenAge);

  const saveContactEmails = async (contactId: string, drafts: ContactEmailDraft[]): Promise<boolean> => {
    const { cleaned, primary } = cleanContactEmailDrafts(drafts);
    const now = new Date().toISOString();
    // The database mirrors the primary address to contacts.email; mirror it locally too.
    const mirror = () => setContacts(prev => prev.map(c => (c.id === contactId ? { ...c, email: primary } : c)));

    if (skipSupabase) {
      setContactEmails(prev => [
        ...prev.filter(row => row.contact_id !== contactId),
        ...cleaned.map(draft => ({
          id: draft.id ?? clientUuid(),
          contact_id: contactId,
          email: draft.email,
          label: draft.label,
          is_primary: draft.email === primary,
          created_at: prev.find(row => row.id === draft.id)?.created_at ?? now,
          updated_at: now,
        })),
      ]);
      mirror();
      return true;
    }

    try {
      // The same diff-and-write the API's PUT /contacts/{id}/emails runs (lib/contact-emails).
      const rows = await writeContactEmails(supabase, contactId, drafts);
      setContactEmails(prev => [...prev.filter(row => row.contact_id !== contactId), ...rows]);
      mirror();
      return true;
    } catch (err) {
      console.error('Failed to save contact emails:', err);
      const message = (err as { code?: string })?.code === '23505'
        ? 'One of these addresses is already saved on this contact. Check the list and save again.'
        : 'Failed to save email addresses';
      toast('error', message);
      try {
        const [rows, contactRows] = await Promise.all([fetchContactEmails(supabase, contactId), fetchContacts(supabase)]);
        setContactEmails(prev => [...prev.filter(row => row.contact_id !== contactId), ...rows]);
        setContacts(contactRows);
      } catch {
        // The next live-sync refetch corrects it.
      }
      return false;
    }
  };

  // Project Contact CRUD
  const addProjectContactAction = async (
    projectId: string,
    contactId: string,
    role: string,
    customRole: string | null,
    isPrimaryClient: boolean
  ) => {
    const before = projectContacts;
    // Already on the project: made the primary client, its role kept.
    const linked = before.find(pc => pc.project_id === projectId && pc.contact_id === contactId);
    if (linked) {
      role = linked.role;
      customRole = linked.custom_role;
    }
    const optimisticId = linked?.id ?? clientUuid();
    const now = new Date().toISOString();
    const contact = contacts.find(c => c.id === contactId);
    const optimistic: ProjectContact = {
      id: optimisticId,
      project_id: projectId,
      contact_id: contactId,
      role,
      custom_role: customRole,
      is_primary_client: isPrimaryClient,
      created_at: linked?.created_at ?? now,
      contact,
    };

    setProjectContacts(prev => {
      let updated = prev.filter(pc => pc.id !== optimisticId);
      // If setting as primary, unset existing primary on this project
      if (isPrimaryClient) {
        updated = updated.map(pc =>
          pc.project_id === projectId && pc.is_primary_client
            ? { ...pc, is_primary_client: false }
            : pc
        );
      }
      return [...updated, optimistic];
    });
    if (skipSupabase) return true;

    try {
      const newPc = await addProjectContactQuery(supabase, projectId, contactId, role, customRole, isPrimaryClient);
      setProjectContacts(prev => prev.map(pc => pc.id === optimisticId ? newPc : pc));

      const project = projects.find(p => p.id === projectId);
      if (project) {
        notify(allMemberIds(), `"${project.name}" contacts updated`, `${actorName()} linked a contact.`, `/projects/${projectId}`, 'project', projectId, 'project_contacts');
      }
      return true;
    } catch {
      // One transaction: a failure leaves the current primary client in place.
      setProjectContacts(rollbackScope(before, pc => pc.project_id === projectId));
      toast('error', 'Could not save the project contact');
      return false;
    }
  };

  const updateProjectContactAction = async (
    pcId: string,
    projectId: string,
    updates: Partial<Pick<ProjectContact, 'role' | 'custom_role' | 'is_primary_client'>>
  ) => {
    const prev = projectContacts;
    setProjectContacts(pcs => {
      let updated = pcs.map(pc =>
        pc.id === pcId ? { ...pc, ...updates } : pc
      );
      // If setting as primary, unset existing primary on this project
      if (updates.is_primary_client) {
        updated = updated.map(pc =>
          pc.project_id === projectId && pc.id !== pcId && pc.is_primary_client
            ? { ...pc, is_primary_client: false }
            : pc
        );
      }
      return updated;
    });
    if (skipSupabase) return;

    try {
      await updateProjectContactQuery(supabase, pcId, projectId, updates);

      const project = projects.find(p => p.id === projectId);
      if (project) {
        notify(allMemberIds(), `"${project.name}" contacts updated`, `${actorName()} updated a contact role.`, `/projects/${projectId}`, 'project', projectId, 'project_contacts');
      }
    } catch (err) {
      setProjectContacts(rollbackScope(prev, pc => pc.id === pcId || pc.project_id === projectId));
      toast('error', 'Failed to update project contact');
    }
  };

  const removeProjectContactAction = async (pcId: string, projectId: string) => {
    const prev = projectContacts;
    setProjectContacts(pcs => pcs.filter(pc => pc.id !== pcId));
    if (skipSupabase) return;

    try {
      await removeProjectContactQuery(supabase, pcId);

      const project = projects.find(p => p.id === projectId);
      if (project) {
        notify(allMemberIds(), `"${project.name}" contacts updated`, `${actorName()} removed a contact.`, `/projects/${projectId}`, 'project', projectId, 'project_contacts');
      }
    } catch (err) {
      setProjectContacts(rollbackScope(prev, pc => pc.id === pcId));
      toast('error', 'Failed to remove contact from project');
    }
  };

  // Lead CRUD
  const addLead = async (lead: Omit<Lead, 'id' | 'created_at' | 'updated_at'>) => {
    const memberIds = lead.member_ids || [];

    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const optimistic: Lead = {
      ...lead,
      id: optimisticId,
      member_ids: memberIds,
      contact_id: lead.contact_id || null,
      created_at: now,
      updated_at: now,
    };

    setLeads(prev => [optimistic, ...prev]);
    if (skipSupabase) return true;

    try {
      // insertLead auto-creates a contact + lead_contacts junction when no contact_id is provided
      const newLead = await insertLead(supabase, { ...lead, contact_id: lead.contact_id || null, created_by: teamMemberId }, memberIds);
      setLeads(prev => prev.map(l => l.id === optimisticId ? newLead : l));

      // Refresh contacts so the auto-created contact appears in the UI
      if (!lead.contact_id && newLead.contact_id) {
        try {
          const [freshContacts, freshLeadContacts] = await Promise.all([fetchContacts(supabase), fetchAllLeadContacts(supabase)]);
          setContacts(freshContacts);
          setLeadContacts(freshLeadContacts);
        } catch {
          // The lead is already saved. Do not invite a duplicate submission.
          toast('error', 'Lead created. Refresh the page to see the new contact.');
        }
      }

      notify(allMemberIds(), `New lead "${lead.name}" created`, `${actorName()} created a new lead.`, `/leads/${newLead.id}`, 'lead', newLead.id, 'lead_created');
      return true;
    } catch (err) {
      setLeads(prev => prev.filter(l => l.id !== optimisticId));
      toast('error', 'Could not confirm the new lead. Check Leads before trying again.');
      return false;
    }
  };

  const updateLead = async (id: string, updates: Partial<Lead>) => {
    const prevLeads = leads;
    const prevContacts = contacts;
    const currentLead = leads.find(l => l.id === id);

    setLeads(l => l.map(lead =>
      lead.id === id ? { ...lead, ...updates, updated_at: new Date().toISOString() } : lead
    ));

    // Sync identity fields to the linked primary contact
    const identityFields: Partial<Contact> = {};
    if (updates.name !== undefined) identityFields.name = updates.name;
    if (updates.email !== undefined) identityFields.email = updates.email;
    if (updates.phone !== undefined) identityFields.phone = updates.phone;
    if (updates.company !== undefined) identityFields.company = updates.company;

    const contactId = updates.contact_id !== undefined ? updates.contact_id : currentLead?.contact_id;
    const hasIdentityUpdates = Object.keys(identityFields).length > 0;

    if (hasIdentityUpdates && contactId) {
      setContacts(c => c.map(contact =>
        contact.id === contactId ? { ...contact, ...identityFields, updated_at: new Date().toISOString() } : contact
      ));
    }
    if (skipSupabase) return true;

    try {
      await patchLead(supabase, id, updates, updates.member_ids);
      // Sync identity fields to linked contact in DB
      if (hasIdentityUpdates && contactId) {
        try {
          await patchContact(supabase, contactId, identityFields);
        } catch {
          // Non-critical: lead update succeeded
        }
      }

      if (currentLead) {
        if (updates.status && updates.status !== currentLead.status) {
          const statusLabel = updates.status.charAt(0).toUpperCase() + updates.status.slice(1);
          notify(allMemberIds(), `Lead "${currentLead.name}" moved to ${statusLabel}`, `${actorName()} updated the lead status.`, `/leads/${id}`, 'lead', id, 'lead_status');
        } else {
          notify(allMemberIds(), `Lead "${currentLead.name}" was updated`, `${actorName()} updated the lead.`, `/leads/${id}`, 'lead', id, 'lead_updates');
        }
      }
      return true;
    } catch (err) {
      setLeads(rollbackScope(prevLeads, lead => lead.id === id));
      if (hasIdentityUpdates && contactId) {
        setContacts(rollbackScope(prevContacts, contact => contact.id === contactId));
      }
      toast('error', 'Failed to update lead');
      return false;
    }
  };

  const deleteLead = async (id: string) => {
    const prev = leads;
    const deletedLead = leads.find(l => l.id === id);
    const prevInteractions = leadInteractions;
    const prevProposals = leadProposals;
    const prevFields = leadFields;
    const prevLeadContacts = leadContacts;
    setLeads(l => l.filter(lead => lead.id !== id));
    setLeadInteractions(i => i.filter(int => int.lead_id !== id));
    setLeadProposals(p => p.filter(prop => prop.lead_id !== id));
    setLeadFields(f => f.filter(field => field.lead_id !== id));
    setLeadContacts(lc => lc.filter(c => c.lead_id !== id));
    if (skipSupabase) {
      trashInDemo('leads', id, deletedLead?.name ?? 'Lead', null, null, () => {
        setLeads(rollbackScope(prev, lead => lead.id === id));
        setLeadInteractions(putBackRows(prevInteractions.filter(int => int.lead_id === id)));
        setLeadProposals(putBackRows(prevProposals.filter(prop => prop.lead_id === id)));
        setLeadFields(rollbackScope(prevFields, field => field.lead_id === id));
        setLeadContacts(rollbackScope(prevLeadContacts, c => c.lead_id === id));
      });
      return true;
    }

    try {
      await removeLead(supabase, id);
      if (deletedLead) {
        notify(allMemberIds(), `Lead "${deletedLead.name}" was moved to Trash`, `${actorName()} moved a lead to Trash.`, null, 'lead', id, 'lead_deleted');
      }
      return true;
    } catch (err) {
      setLeads(rollbackScope(prev, lead => lead.id === id));
      setLeadInteractions(rollbackScope(prevInteractions, int => int.lead_id === id));
      setLeadProposals(rollbackScope(prevProposals, prop => prop.lead_id === id));
      setLeadFields(rollbackScope(prevFields, field => field.lead_id === id));
      setLeadContacts(rollbackScope(prevLeadContacts, lc => lc.lead_id === id));
      toast('error', 'Failed to delete lead');
      return false;
    }
  };

  const convertLeadAction = async (leadId: string, projectName: string, projectColor: string, projectDescription: string): Promise<string | null> => {
    const lead = leads.find(l => l.id === leadId);
    if (!lead) return null;

    const optimisticProjectId = clientUuid();
    const optimisticPcId = clientUuid();
    const now = new Date().toISOString();

    // If lead has no contact, we'll create one
    let optimisticContactId = lead.contact_id;
    let optimisticContact: Contact | undefined;
    if (!optimisticContactId) {
      optimisticContactId = clientUuid();
      optimisticContact = {
        id: optimisticContactId,
        name: lead.name,
        email: lead.email,
        phone: lead.phone,
        company: lead.company,
        notes: '',
        color: projectColor,
        avatar_url: '',
        created_by: teamMemberId,
        created_at: now,
        updated_at: now,
      };
      setContacts(prev => [optimisticContact!, ...prev]);
    }

    const existingContact = contacts.find(c => c.id === optimisticContactId);

    const optimisticProject: Project = {
      id: optimisticProjectId,
      name: projectName,
      description: projectDescription,
      color: projectColor,
      status: 'active',
      start_date: null,
      due_date: null,
      hourly_tracking: false,
      hourly_rate: null,
      budget_type: null,
      budget_value: null,
      autonomous_enabled: false,
      auto_merge_enabled: false,
      integration_branch: 'dev',
      production_branch: 'main',
      suggestions_per_cycle: 3,
      suggestion_queue_cap: 10,
      audit_interval_hours: 4,
      repo_path: null,
      member_ids: lead.member_ids || [],
      created_by: teamMemberId,
      created_at: now,
      updated_at: now,
    };

    const optimisticPc: ProjectContact = {
      id: optimisticPcId,
      project_id: optimisticProjectId,
      contact_id: optimisticContactId!,
      role: 'Client',
      custom_role: null,
      is_primary_client: true,
      created_at: now,
      contact: optimisticContact || existingContact,
    };

    setProjects(prev => [optimisticProject, ...prev]);
    setProjectContacts(prev => [...prev, optimisticPc]);
    setLeads(prev => prev.map(l =>
      l.id === leadId ? { ...l, status: 'won' as const, contact_id: optimisticContactId, updated_at: now } : l
    ));
    if (skipSupabase) return null;

    try {
      // The server converts (members hold no INSERT on projects): the same
      // service and rights as POST /api/v1/leads/{id}/convert.
      const result = await workspaceApi<Awaited<ReturnType<typeof convertLeadQuery>>>(`/api/workspace/leads/${encodeURIComponent(leadId)}/convert`, {
        method: 'POST',
        body: { project_name: projectName, project_color: projectColor, project_description: projectDescription },
      });
      // Replace optimistic contact if we created one
      if (optimisticContact) {
        setContacts(prev => prev.map(c => c.id === optimisticContactId ? result.contact : c));
      }
      setProjects(prev => prev.map(p => p.id === optimisticProjectId ? result.project : p));
      setProjectContacts(prev => prev.map(pc => pc.id === optimisticPcId ? result.projectContact : pc));
      setLeads(prev => prev.map(l => l.id === leadId ? result.lead : l));
      // Add additional project contacts from lead contacts
      if (result.additionalProjectContacts && result.additionalProjectContacts.length > 0) {
        setProjectContacts(prev => [...prev, ...result.additionalProjectContacts]);
      }

      notify(allMemberIds(), `Lead "${lead.name}" converted to project`, `${actorName()} converted the lead.`, `/leads/${leadId}`, 'lead', leadId, 'lead_conversions');
      return (result.project as Project).id;
    } catch (err) {
      // Rollback
      if (optimisticContact) {
        setContacts(prev => prev.filter(c => c.id !== optimisticContactId));
      }
      setProjects(prev => prev.filter(p => p.id !== optimisticProjectId));
      setProjectContacts(prev => prev.filter(pc => pc.id !== optimisticPcId));
      setLeads(prev => prev.map(l =>
        l.id === leadId ? lead : l
      ));
      // The convert dialog shows the reason inline, so no toast here.
      throw err;
    }
  };

  // Lead Interaction CRUD
  const addLeadInteraction = async (interaction: Omit<LeadInteraction, 'id' | 'created_at' | 'updated_at'>) => {
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const optimistic: LeadInteraction = {
      ...interaction,
      id: optimisticId,
      created_at: now,
      updated_at: now,
    };

    setLeadInteractions(prev => [optimistic, ...prev]);
    if (skipSupabase) return true;

    try {
      const newInteraction = await insertLeadInteraction(supabase, { ...interaction, created_by: teamMemberId });
      setLeadInteractions(prev => prev.map(i => i.id === optimisticId ? newInteraction : i));

      const lead = leads.find(l => l.id === interaction.lead_id);
      if (lead) {
        const typeLabel = interaction.type.replace('_', ' ');
        notify(allMemberIds(), `New ${typeLabel} on lead "${lead.name}"`, `${actorName()} logged a ${typeLabel}.`, `/leads/${interaction.lead_id}`, 'lead', interaction.lead_id, 'lead_interactions');
      }
      return true;
    } catch (err) {
      setLeadInteractions(prev => prev.filter(i => i.id !== optimisticId));
      toast('error', 'Failed to add interaction');
      return false;
    }
  };

  const updateLeadInteraction = async (id: string, updates: Partial<LeadInteraction>) => {
    const prev = leadInteractions;
    setLeadInteractions(i => i.map(int =>
      int.id === id ? { ...int, ...updates, updated_at: new Date().toISOString() } : int
    ));
    if (skipSupabase) return true;

    try {
      await patchLeadInteraction(supabase, id, updates);

      const interaction = leadInteractions.find(i => i.id === id);
      if (interaction) {
        const lead = leads.find(l => l.id === interaction.lead_id);
        if (lead) {
          notify(allMemberIds(), `Lead "${lead.name}" was updated`, `${actorName()} updated an interaction.`, `/leads/${lead.id}`, 'lead', lead.id, 'lead_interactions');
        }
      }
      return true;
    } catch (err) {
      setLeadInteractions(rollbackScope(prev, int => int.id === id));
      toast('error', 'Failed to update interaction');
      return false;
    }
  };

  const deleteLeadInteraction = async (id: string) => {
    const prev = leadInteractions;
    const deletedInteraction = leadInteractions.find(i => i.id === id);
    setLeadInteractions(i => i.filter(int => int.id !== id));
    if (skipSupabase) {
      trashInDemo('lead_interactions', id, deletedInteraction?.title ?? 'Interaction',
        leads.find(l => l.id === deletedInteraction?.lead_id)?.name ?? null, null, () => setLeadInteractions(rollbackScope(prev, int => int.id === id)),
        deletedInteraction ? { type: 'leads', id: deletedInteraction.lead_id } : undefined);
      return true;
    }

    try {
      await removeLeadInteraction(supabase, id);
      if (deletedInteraction) {
        const lead = leads.find(l => l.id === deletedInteraction.lead_id);
        if (lead) {
          notify(allMemberIds(), `Lead "${lead.name}" interaction removed`, `${actorName()} moved an interaction to Trash.`, `/leads/${lead.id}`, 'lead', lead.id, 'lead_interactions');
        }
      }
      return true;
    } catch (err) {
      setLeadInteractions(rollbackScope(prev, int => int.id === id));
      toast('error', 'Failed to delete interaction');
      return false;
    }
  };

  // Lead Proposal CRUD
  const addLeadProposal = async (proposal: Omit<LeadProposal, 'id' | 'created_at' | 'updated_at'>) => {
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const optimistic: LeadProposal = {
      ...proposal,
      id: optimisticId,
      created_at: now,
      updated_at: now,
    };

    setLeadProposals(prev => [optimistic, ...prev]);
    if (skipSupabase) return true;

    try {
      const newProposal = await insertLeadProposal(supabase, { ...proposal, created_by: teamMemberId });
      setLeadProposals(prev => prev.map(p => p.id === optimisticId ? newProposal : p));

      const lead = leads.find(l => l.id === proposal.lead_id);
      if (lead) {
        notify(allMemberIds(), `New proposal for "${lead.name}"`, `${actorName()} added a proposal.`, `/leads/${proposal.lead_id}`, 'lead', proposal.lead_id, 'lead_proposals');
      }
      return true;
    } catch (err) {
      setLeadProposals(prev => prev.filter(p => p.id !== optimisticId));
      toast('error', 'Failed to add proposal');
      return false;
    }
  };

  const updateLeadProposal = async (id: string, updates: Partial<LeadProposal>) => {
    const prev = leadProposals;
    setLeadProposals(p => p.map(prop =>
      prop.id === id ? { ...prop, ...updates, updated_at: new Date().toISOString() } : prop
    ));
    if (skipSupabase) return true;

    try {
      await patchLeadProposal(supabase, id, updates);

      const proposal = leadProposals.find(p => p.id === id);
      if (proposal) {
        const lead = leads.find(l => l.id === proposal.lead_id);
        if (lead) {
          notify(allMemberIds(), `Lead "${lead.name}" proposal updated`, `${actorName()} updated a proposal.`, `/leads/${lead.id}`, 'lead', lead.id, 'lead_proposals');
        }
      }
      return true;
    } catch (err) {
      setLeadProposals(rollbackScope(prev, prop => prop.id === id));
      toast('error', 'Failed to update proposal');
      return false;
    }
  };

  const deleteLeadProposal = async (id: string) => {
    const prev = leadProposals;
    const deletedProposal = leadProposals.find(p => p.id === id);
    setLeadProposals(p => p.filter(prop => prop.id !== id));
    if (skipSupabase) {
      trashInDemo('lead_proposals', id, deletedProposal?.title ?? 'Proposal',
        leads.find(l => l.id === deletedProposal?.lead_id)?.name ?? null, null, () => setLeadProposals(rollbackScope(prev, prop => prop.id === id)),
        deletedProposal ? { type: 'leads', id: deletedProposal.lead_id } : undefined);
      return true;
    }

    try {
      await removeLeadProposal(supabase, id);
      if (deletedProposal) {
        const lead = leads.find(l => l.id === deletedProposal.lead_id);
        if (lead) {
          notify(allMemberIds(), `Lead "${lead.name}" proposal removed`, `${actorName()} moved a proposal to Trash.`, `/leads/${lead.id}`, 'lead', lead.id, 'lead_proposals');
        }
      }
      return true;
    } catch (err) {
      setLeadProposals(rollbackScope(prev, prop => prop.id === id));
      toast('error', 'Failed to delete proposal');
      return false;
    }
  };

  // Lead Field CRUD
  const setLeadFieldAction = async (leadId: string, fieldKey: string, value: string) => {
    const existing = leadFields.find(f => f.lead_id === leadId && f.field_key === fieldKey);
    const now = new Date().toISOString();

    if (existing) {
      // Update existing
      const prev = leadFields;
      setLeadFields(f => f.map(field =>
        field.id === existing.id ? { ...field, value, updated_at: now } : field
      ));
      if (skipSupabase) return;

      try {
        const updated = await upsertLeadField(supabase, leadId, fieldKey, value);
        setLeadFields(f => f.map(field =>
          field.id === existing.id ? updated : field
        ));
        const lead = leads.find(l => l.id === leadId);
        if (lead) notify(allMemberIds(), `Lead "${lead.name}" was updated`, `${actorName()} updated lead details.`, `/leads/${leadId}`, 'lead', leadId, 'lead_updates');
      } catch (err) {
        setLeadFields(rollbackScope(prev, field => field.id === existing.id));
        toast('error', 'Failed to update field');
      }
    } else {
      // Create new
      const optimisticId = clientUuid();
      const optimistic: LeadField = {
        id: optimisticId,
        lead_id: leadId,
        field_key: fieldKey,
        value,
        created_at: now,
        updated_at: now,
      };

      setLeadFields(prev => [...prev, optimistic]);
      if (skipSupabase) return;

      try {
        const created = await upsertLeadField(supabase, leadId, fieldKey, value);
        setLeadFields(prev => prev.map(f => f.id === optimisticId ? created : f));
        const lead = leads.find(l => l.id === leadId);
        if (lead) notify(allMemberIds(), `Lead "${lead.name}" was updated`, `${actorName()} updated lead details.`, `/leads/${leadId}`, 'lead', leadId, 'lead_updates');
      } catch (err) {
        setLeadFields(prev => prev.filter(f => f.id !== optimisticId));
        toast('error', 'Failed to add field');
      }
    }
  };

  const deleteLeadFieldAction = async (id: string, leadId: string): Promise<boolean> => {
    const prev = leadFields;
    setLeadFields(f => f.filter(field => field.id !== id));
    if (skipSupabase) {
      const field = prev.find(f => f.id === id);
      trashInDemo('lead_fields', id, field ? `${field.field_key}: ${field.value}` : 'Lead field', leads.find(l => l.id === leadId)?.name ?? null, null,
        () => setLeadFields(rollbackScope(prev, f => f.id === id)), { type: 'leads', id: leadId });
      return true;
    }

    try {
      await removeLeadFieldQuery(supabase, id);
      const lead = leads.find(l => l.id === leadId);
      if (lead) {
        notify(allMemberIds(), `Lead "${lead.name}" field removed`, `${actorName()} removed a lead field.`, `/leads/${leadId}`, 'lead', leadId, 'lead_updates');
      }
      return true;
    } catch (err) {
      setLeadFields(rollbackScope(prev, field => field.id === id));
      toast('error', 'Failed to remove field');
      return false;
    }
  };

  // Lead Contact CRUD
  const addLeadContactAction = async (
    leadId: string,
    contactId: string,
    role: string,
    customRole: string | null,
    isPrimaryClient: boolean
  ) => {
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const contact = contacts.find(c => c.id === contactId);
    const optimistic: LeadContact = {
      id: optimisticId,
      lead_id: leadId,
      contact_id: contactId,
      role,
      custom_role: customRole,
      is_primary_client: isPrimaryClient,
      created_at: now,
      contact,
    };

    setLeadContacts(prev => {
      let updated = [...prev];
      if (isPrimaryClient) {
        updated = updated.map(lc =>
          lc.lead_id === leadId && lc.is_primary_client
            ? { ...lc, is_primary_client: false }
            : lc
        );
      }
      return [...updated, optimistic];
    });

    // If setting as primary, also update lead.contact_id
    if (isPrimaryClient) {
      setLeads(prev => prev.map(l =>
        l.id === leadId ? { ...l, contact_id: contactId, updated_at: now } : l
      ));
    }
    if (skipSupabase) return;

    try {
      const newLc = await addLeadContactQuery(supabase, leadId, contactId, role, customRole, isPrimaryClient);
      setLeadContacts(prev => prev.map(lc => lc.id === optimisticId ? newLc : lc));
      if (isPrimaryClient) {
        await patchLead(supabase, leadId, { contact_id: contactId });
      }

      const lead = leads.find(l => l.id === leadId);
      if (lead) {
        notify(allMemberIds(), `Lead "${lead.name}" contacts updated`, `${actorName()} linked a contact.`, `/leads/${leadId}`, 'lead', leadId, 'lead_contacts');
      }
    } catch (err) {
      setLeadContacts(prev => prev.filter(lc => lc.id !== optimisticId));
      if (isPrimaryClient) {
        const lead = leads.find(l => l.id === leadId);
        if (lead) setLeads(prev => prev.map(l => l.id === leadId ? lead : l));
      }
      toast('error', 'Failed to add contact to lead');
    }
  };

  const updateLeadContactAction = async (
    lcId: string,
    leadId: string,
    updates: Partial<Pick<LeadContact, 'role' | 'custom_role' | 'is_primary_client'>>
  ) => {
    const prev = leadContacts;
    const prevLeads = leads;
    setLeadContacts(lcs => {
      let updated = lcs.map(lc =>
        lc.id === lcId ? { ...lc, ...updates } : lc
      );
      if (updates.is_primary_client) {
        updated = updated.map(lc =>
          lc.lead_id === leadId && lc.id !== lcId && lc.is_primary_client
            ? { ...lc, is_primary_client: false }
            : lc
        );
      }
      return updated;
    });

    // If setting as primary, update lead.contact_id
    if (updates.is_primary_client) {
      const lc = leadContacts.find(l => l.id === lcId);
      if (lc) {
        setLeads(ls => ls.map(l =>
          l.id === leadId ? { ...l, contact_id: lc.contact_id, updated_at: new Date().toISOString() } : l
        ));
      }
    }
    if (skipSupabase) return;

    try {
      await updateLeadContactQuery(supabase, lcId, leadId, updates);
      if (updates.is_primary_client) {
        const lc = leadContacts.find(l => l.id === lcId);
        if (lc) await patchLead(supabase, leadId, { contact_id: lc.contact_id });
      }

      const lead = leads.find(l => l.id === leadId);
      if (lead) {
        notify(allMemberIds(), `Lead "${lead.name}" contacts updated`, `${actorName()} updated a contact role.`, `/leads/${leadId}`, 'lead', leadId, 'lead_contacts');
      }
    } catch (err) {
      setLeadContacts(rollbackScope(prev, lc => lc.id === lcId || lc.lead_id === leadId));
      setLeads(rollbackScope(prevLeads, lead => lead.id === leadId));
      toast('error', 'Failed to update lead contact');
    }
  };

  const removeLeadContactAction = async (lcId: string, leadId: string) => {
    const prev = leadContacts;
    const prevLeads = leads;
    const removingLc = leadContacts.find(lc => lc.id === lcId);
    setLeadContacts(lcs => lcs.filter(lc => lc.id !== lcId));

    // If removing primary, clear lead.contact_id
    if (removingLc?.is_primary_client) {
      setLeads(ls => ls.map(l =>
        l.id === leadId ? { ...l, contact_id: null, updated_at: new Date().toISOString() } : l
      ));
    }
    if (skipSupabase) return;

    try {
      await removeLeadContactQuery(supabase, lcId);
      if (removingLc?.is_primary_client) {
        await patchLead(supabase, leadId, { contact_id: null });
      }

      const lead = leads.find(l => l.id === leadId);
      if (lead) {
        notify(allMemberIds(), `Lead "${lead.name}" contacts updated`, `${actorName()} removed a contact.`, `/leads/${leadId}`, 'lead', leadId, 'lead_contacts');
      }
    } catch (err) {
      setLeadContacts(rollbackScope(prev, lc => lc.id === lcId));
      setLeads(rollbackScope(prevLeads, lead => lead.id === leadId));
      toast('error', 'Failed to remove contact from lead');
    }
  };

  // Portal Settings CRUD
  const upsertPortalSettingsAction = async (
    projectId: string,
    settings: Partial<Omit<PortalSettings, 'id' | 'project_id' | 'created_at' | 'updated_at'>>
  ) => {
    const existing = portalSettings.find(ps => ps.project_id === projectId);
    const now = new Date().toISOString();

    if (existing) {
      const prev = portalSettings;
      setPortalSettings(ps => ps.map(s =>
        s.project_id === projectId ? { ...s, ...settings, updated_at: now } : s
      ));
      if (skipSupabase) return;

      try {
        const updated = await upsertPortalSettingsQuery(supabase, projectId, settings);
        setPortalSettings(ps => ps.map(s => s.project_id === projectId ? updated : s));
        if (settings.enabled !== undefined && settings.enabled !== existing.enabled) {
          const project = projects.find(p => p.id === projectId);
          const action = settings.enabled ? 'enabled' : 'disabled';
          notify(allMemberIds(), `Portal ${action} for "${project?.name || 'project'}"`, `${actorName()} ${action} the client portal.`, `/projects/${projectId}`, 'project', projectId, 'portal_settings');
        }
      } catch (err) {
        setPortalSettings(rollbackScope(prev, s => s.project_id === projectId));
        toast('error', 'Failed to update portal settings');
      }
    } else {
      const optimisticId = clientUuid();
      const project = projects.find(p => p.id === projectId);
      const token = generatePortalSlug(project?.name || projectId);
      const optimistic: PortalSettings = {
        id: optimisticId,
        project_id: projectId,
        enabled: settings.enabled ?? false,
        token,
        pin: settings.pin ?? null,
        welcome_message: settings.welcome_message ?? '',
        logo_url: settings.logo_url ?? '',
        accent_color: settings.accent_color ?? DEFAULT_ITEM_COLOR,
        show_progress: settings.show_progress ?? true,
        show_files: settings.show_files ?? true,
        show_hours: settings.show_hours ?? true,
        show_updates: settings.show_updates ?? true,
        show_credentials: settings.show_credentials ?? false,
        show_invoices: settings.show_invoices ?? false,
        section_order: settings.section_order ?? [...DEFAULT_SECTION_ORDER],
        notification_thresholds: settings.notification_thresholds ?? [50, 75, 90, 100],
        alert_mode: settings.alert_mode ?? 'percentage',
        dollar_interval: settings.dollar_interval ?? null,
        require_alert_approval: settings.require_alert_approval ?? true,
        rearm_thresholds_on_budget_change: settings.rearm_thresholds_on_budget_change ?? false,
        created_at: now,
        updated_at: now,
      };

      setPortalSettings(prev => [...prev, optimistic]);
      if (skipSupabase) return;

      try {
        const created = await upsertPortalSettingsQuery(supabase, projectId, settings);
        setPortalSettings(prev => prev.map(s => s.id === optimisticId ? created : s));
      } catch (err) {
        setPortalSettings(prev => prev.filter(s => s.id !== optimisticId));
        toast('error', 'Failed to create portal settings');
      }
    }
  };

  const updatePortalSlugAction = async (projectId: string, newSlug: string) => {
    const existing = portalSettings.find(ps => ps.project_id === projectId);
    if (!existing) return;

    const normalized = newSlug
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^-|-$/g, '');
    if (!normalized) return;

    // Optimistic update
    const prev = portalSettings;
    setPortalSettings(ps => ps.map(s =>
      s.project_id === projectId ? { ...s, token: normalized, updated_at: new Date().toISOString() } : s
    ));
    if (skipSupabase) return;

    try {
      const updated = await updatePortalSlugQuery(supabase, projectId, newSlug);
      setPortalSettings(ps => ps.map(s => s.project_id === projectId ? updated : s));
    } catch (err) {
      setPortalSettings(rollbackScope(prev, s => s.project_id === projectId));
      toast('error', 'Failed to update portal slug');
    }
  };

  // Portal Update CRUD
  const savePortalUpdate: AppContextType['savePortalUpdate'] = async (update, editing, files, removedIds) => {
    if (!hasPermission(access, 'portal.manage')) throw new Error('Portal management access required');
    const { id, project_id, ...fields } = update;
    const now = new Date().toISOString();
    const existing = portalUpdates.find(row => row.id === id && row.project_id === project_id);
    const post = { ...fields, project_id, author_id: teamMemberId, pinned: false };
    const saved: PortalUpdate = skipSupabase
      ? { ...post, id, created_at: now, ...existing, ...fields, updated_at: now }
      : editing
        ? await patchPortalUpdateQuery(supabase, id, fields)
        : await insertPortalUpdateQuery(supabase, post, id);
    // Each write commits separately. Keep confirmed changes visible even if a later step fails.
    setPortalUpdates(rows => rows.some(row => row.id === id)
      ? rows.map(row => row.id === id ? saved : row)
      : [saved, ...rows]);

    try {
      for (const attachmentId of removedIds) {
        if (!skipSupabase) await removePortalUpdateAttachmentQuery(supabase, attachmentId);
        setPortalUpdateAttachments(rows => rows.filter(row => row.id !== attachmentId));
      }
      if (files.length) {
        const attachments = files.map(file => ({ ...file, update_id: id, uploaded_by: teamMemberId }));
        const created = skipSupabase
          ? attachments.map(file => ({ ...file, created_at: now, updated_at: now }))
          : await insertPortalUpdateAttachmentsQuery(supabase, attachments, files.map(file => file.id));
        const ids = new Set(created.map(file => file.id));
        setPortalUpdateAttachments(rows => [...rows.filter(row => !ids.has(row.id)), ...created]);
      }
    } catch (cause) {
      throw new PortalAttachmentError('The update is live, but some file changes are unconfirmed. Retry to finish.', { cause });
    }

    if (!skipSupabase) {
      notify(allMemberIds(), editing ? 'Portal update edited' : `New portal update: "${update.title}"`,
        `${actorName()} ${editing ? 'edited' : 'posted'} a portal update.`, `/projects/${project_id}`, 'project', project_id, 'portal_updates');
    }
  };

  const deletePortalUpdate = async (id: string): Promise<boolean> => {
    const prev = portalUpdates;
    const prevAttachments = portalUpdateAttachments;
    const existing = portalUpdates.find(u => u.id === id);
    setPortalUpdates(u => u.filter(upd => upd.id !== id));
    setPortalUpdateAttachments(a => a.filter(att => att.update_id !== id));
    if (skipSupabase) {
      trashInDemo('portal_updates', id, existing?.title ?? 'Portal update', projectName(existing?.project_id), existing?.project_id ?? null, () => {
        setPortalUpdates(rollbackScope(prev, upd => upd.id === id));
        setPortalUpdateAttachments(putBackRows(prevAttachments.filter(att => att.update_id === id)));
      });
      return true;
    }

    try {
      await removePortalUpdateQuery(supabase, id);
      if (existing) {
        notify(allMemberIds(), 'Portal update moved to Trash', `${actorName()} moved a portal update to Trash.`, `/projects/${existing.project_id}`, 'project', existing.project_id, 'portal_updates');
      }
      return true;
    } catch (err) {
      setPortalUpdates(rollbackScope(prev, upd => upd.id === id));
      setPortalUpdateAttachments(rollbackScope(prevAttachments, att => att.update_id === id));
      toast('error', 'Failed to delete update');
      return false;
    }
  };

  const deletePortalUpdateAttachment = async (id: string) => {
    const prev = portalUpdateAttachments;
    const existing = portalUpdateAttachments.find(a => a.id === id);
    setPortalUpdateAttachments(a => a.filter(att => att.id !== id));
    if (skipSupabase) {
      trashInDemo('portal_update_attachments', id, existing?.name ?? 'Attachment', portalUpdates.find(u => u.id === existing?.update_id)?.title ?? null, null,
        () => setPortalUpdateAttachments(rollbackScope(prev, att => att.id === id)),
        existing ? { type: 'portal_updates', id: existing.update_id } : undefined);
      return;
    }

    try {
      await removePortalUpdateAttachmentQuery(supabase, id);
      if (existing) {
        const update = portalUpdates.find(u => u.id === existing.update_id);
        if (update) {
          notify(allMemberIds(), 'Portal attachment removed', `${actorName()} removed a portal attachment.`, `/projects/${update.project_id}`, 'project', update.project_id, 'portal_updates');
        }
      }
    } catch (err) {
      setPortalUpdateAttachments(rollbackScope(prev, att => att.id === id));
      toast('error', 'Failed to delete attachment');
    }
  };

  // Credential CRUD (encryption happens server-side via internal API routes)
  const addCredential = async (
    projectId: string,
    data: { label: string; category: string; fields: Record<string, string> },
  ): Promise<ProjectCredentialListItem | undefined> => {
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const optimistic: ProjectCredentialListItem = {
      id: optimisticId,
      project_id: projectId,
      label: data.label,
      category: data.category as CredentialCategory,
      submitted_by_client: false,
      submitted_by_name: '',
      created_by: teamMemberId,
      created_at: now,
      updated_at: now,
    };
    setProjectCredentials(prev => [optimistic, ...prev]);
    if (skipSupabase) return optimistic;

    try {
      const res = await fetch('/api/credentials/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project_id: projectId, ...data, created_by: teamMemberId }),
      });
      if (!res.ok) throw new Error('Failed to create credential');
      const result = await res.json();
      setProjectCredentials(prev => prev.map(c => c.id === optimisticId ? result.data : c));
      const project = projects.find(p => p.id === projectId);
      notify(allMemberIds(), 'New key added', `${actorName()} added a key to "${project?.name || 'project'}".`, `/projects/${projectId}`, 'project', projectId, 'portal_settings');
      return result.data;
    } catch {
      setProjectCredentials(prev => prev.filter(c => c.id !== optimisticId));
      toast('error', 'Could not save the key. Try again.');
      return undefined;
    }
  };

  const updateCredential = async (
    id: string,
    data: { label?: string; category?: string; fields?: Record<string, string> },
  ) => {
    const prev = projectCredentials;
    const existing = projectCredentials.find(c => c.id === id);
    setProjectCredentials(creds =>
      creds.map(c => c.id === id ? { ...c, ...('label' in data ? { label: data.label! } : {}), ...('category' in data ? { category: data.category as CredentialCategory } : {}), updated_at: new Date().toISOString() } : c),
    );
    if (skipSupabase) return true;

    try {
      const res = await fetch(`/api/credentials/${id}/update`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error();
      const result = await res.json();
      // The answer is the key's own row, without who it is shared with.
      setProjectCredentials(creds => creds.map(c => c.id === id ? { ...c, ...result.data } : c));
      if (existing) {
        const project = projects.find(p => p.id === existing.project_id);
        notify(allMemberIds(), 'Key updated', `${actorName()} updated a key in "${project?.name || 'project'}".`, `/projects/${existing.project_id}`, 'project', existing.project_id, 'portal_settings');
      }
      return true;
    } catch {
      setProjectCredentials(rollbackScope(prev, c => c.id === id));
      toast('error', 'Could not save the key. Try again.');
      return false;
    }
  };

  const deleteCredential = async (id: string): Promise<boolean> => {
    const prev = projectCredentials;
    const existing = projectCredentials.find(c => c.id === id);
    setProjectCredentials(creds => creds.filter(c => c.id !== id));
    if (skipSupabase) {
      trashInDemo('project_credentials', id, existing?.label ?? 'Key', projectName(existing?.project_id), existing?.project_id ?? null,
        () => setProjectCredentials(rollbackScope(prev, c => c.id === id)));
      return true;
    }

    try {
      const res = await fetch(`/api/credentials/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error();
      if (existing) {
        const project = projects.find(p => p.id === existing.project_id);
        notify(allMemberIds(), 'Key moved to Trash', `${actorName()} moved a key on "${project?.name || 'project'}" to Trash.`, `/projects/${existing.project_id}`, 'project', existing.project_id, 'portal_settings');
      }
      return true;
    } catch {
      setProjectCredentials(rollbackScope(prev, c => c.id === id));
      toast('error', 'Could not move the key to Trash');
      return false;
    }
  };

  const shareCredential = async (id: string, memberIds: string[]): Promise<boolean> => {
    try {
      if (!skipSupabase) {
        const res = await fetch('/api/workspace/credentials', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential_id: id, member_ids: memberIds }),
        });
        if (!res.ok) return false;
      }
      setProjectCredentials(creds => creds.map(c => c.id === id ? { ...c, shared_member_ids: memberIds } : c));
      return true;
    } catch {
      return false;
    }
  };

  const revealCredential = async (id: string): Promise<CredentialPayload | null> => {
    if (skipSupabase) {
      return { username: 'demo_user', password: 'demo_pass', url: 'https://example.com', notes: 'Demo credential' };
    }
    try {
      const res = await fetch(`/api/credentials/${id}/reveal`);
      if (!res.ok) throw new Error();
      const result = await res.json();
      return result.data;
    } catch {
      return null;
    }
  };

  // Entity File CRUD
  const addEntityFile = async (file: Omit<EntityFile, 'id' | 'created_at' | 'updated_at'>): Promise<boolean> => {
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const optimistic: EntityFile = {
      ...file,
      visibility: file.visibility || 'internal',
      id: optimisticId,
      created_at: now,
      updated_at: now,
    };

    setEntityFiles(prev => [optimistic, ...prev]);
    if (skipSupabase) return true;

    try {
      const created = await insertEntityFileQuery(supabase, file);
      setEntityFiles(prev => prev.map(f => f.id === optimisticId ? created : f));
      announce('entity_file', created.id);
      return true;
    } catch {
      setEntityFiles(prev => prev.filter(f => f.id !== optimisticId));
      toast('error', 'Failed to upload file');
      return false;
    }
  };

  const replaceEntityFileContent = async (
    id: string,
    content: Pick<EntityFile, 'name' | 'file_url' | 'file_size' | 'mime_type'>,
  ): Promise<boolean> => {
    const prev = entityFiles;
    const existing = entityFiles.find(f => f.id === id);
    setEntityFiles(f => f.map(file => file.id === id ? { ...file, ...content, updated_at: new Date().toISOString() } : file));
    if (skipSupabase) return true;

    try {
      const updated = await replaceEntityFileContentQuery(supabase, id, content);
      setEntityFiles(f => f.map(file => file.id === id ? updated : file));
      if (existing) {
        const link = existing.entity_type === 'project' ? `/projects/${existing.entity_id}` : existing.entity_type === 'lead' ? `/leads/${existing.entity_id}` : `/contacts/${existing.entity_id}`;
        notify(allMemberIds(), `File updated on ${existing.entity_type}`, `${actorName()} edited "${content.name}".`, link, existing.entity_type, existing.entity_id, 'entity_files');
      }
      return true;
    } catch {
      setEntityFiles(rollbackScope(prev, file => file.id === id));
      toast('error', 'Failed to save note');
      return false;
    }
  };

  const renameEntityFile = async (id: string, name: string) => {
    const prev = entityFiles;
    setEntityFiles(f => f.map(file => file.id === id ? { ...file, name } : file));
    if (skipSupabase) return;

    try {
      await renameEntityFileQuery(supabase, id, name);
    } catch (err) {
      setEntityFiles(rollbackScope(prev, file => file.id === id));
      toast('error', 'Failed to rename file');
    }
  };

  const deleteEntityFile = async (id: string): Promise<boolean> => {
    const prev = entityFiles;
    const existing = entityFiles.find(f => f.id === id);
    setEntityFiles(f => f.filter(file => file.id !== id));
    if (skipSupabase) {
      trashInDemo('entity_files', id, existing?.name ?? 'File', existing?.entity_type === 'project' ? projectName(existing.entity_id) : null,
        existing?.entity_type === 'project' ? existing.entity_id : null, () => setEntityFiles(rollbackScope(prev, file => file.id === id)));
      return true;
    }

    try {
      await removeEntityFileQuery(supabase, id);
      if (existing) {
        const link = existing.entity_type === 'project' ? `/projects/${existing.entity_id}` : existing.entity_type === 'lead' ? `/leads/${existing.entity_id}` : `/contacts/${existing.entity_id}`;
        notify(allMemberIds(), `File removed from ${existing.entity_type}`, `${actorName()} moved an attachment to Trash.`, link, existing.entity_type, existing.entity_id, 'entity_files');
      }
      return true;
    } catch (err) {
      setEntityFiles(rollbackScope(prev, file => file.id === id));
      toast('error', 'Failed to delete file');
      return false;
    }
  };

  const updateEntityFileVisibility = async (id: string, visibility: 'internal' | 'external') => {
    const prev = entityFiles;
    setEntityFiles(f => f.map(file => file.id === id ? { ...file, visibility } : file));
    if (skipSupabase) return;

    try {
      await updateEntityFileVisibilityQuery(supabase, id, visibility);
    } catch (err) {
      setEntityFiles(rollbackScope(prev, file => file.id === id));
      toast('error', 'Failed to update file visibility');
    }
  };

  const getEntityFiles = (entityType: EntityFileType, entityId: string) =>
    entityFiles.filter(ef => ef.entity_type === entityType && ef.entity_id === entityId);

  // Budget alert evaluation (threshold emails) runs server-side. The v1 API
  // routes call it directly; dashboard time-entry mutations trigger it here.
  // Fire-and-forget: alert failures must never surface in the timer UI.
  const triggerBudgetAlerts = (projectId: string) => {
    fetch(`/api/projects/${projectId}/budget-alerts`, { method: 'POST' })
      .then(() => setCommsRefreshSignal(s => s + 1))
      .catch(() => {});
  };

  // Demo invoices and payouts name their hours; the server says it for everyone else.
  const heldTimeRows = useMemo(() => {
    if (!isDemoMode) return timeRows;
    return timeRows.map(row => ({ ...row, held: entryHold({
      invoices: projectInvoices.filter(invoice => invoice.time_allocations?.some(slice => slice.time_entry_id === row.id)).map(invoice => ({ project_invoices: invoice })),
      payouts: demoPayrollData.allocations.filter(slice => slice.time_entry_id === row.id)
        .map(slice => ({ team_member_payouts: demoPayrollData.payouts.find(payout => payout.id === slice.payout_id) ?? null })),
    }) }));
  }, [isDemoMode, timeRows, projectInvoices]);
  const timeTracking = useTimeTracking({
    rows: heldTimeRows,
    rowsRef: timeRowsRef,
    setRows: setTimeRows,
    projects,
    team,
    memberId: teamMemberId,
    runsSeveral: hasPermission(access, 'time.run_several'),
    demo: isDemoMode,
    refresh: () => { void refreshSlice('timeEntries'); },
    announce: (entry, what) => {
      const project = projects.find(p => p.id === entry.project_id)?.name || 'project';
      const [title, message] = {
        logged: [`Time logged on "${project}"`, `${actorName()} logged time.`],
        updated: [`Time entry updated on "${project}"`, `${actorName()} updated a time entry.`],
        trashed: [`Time entry moved to Trash on "${project}"`, `${actorName()} moved a time entry to Trash.`],
      }[what];
      notify(allMemberIds(), title, message, `/projects/${entry.project_id}`, 'project', entry.project_id, 'time_entries');
    },
    timeChanged: triggerBudgetAlerts,
    trashInDemo: (entry, restore) => trashInDemo('project_time_entries', entry.id, entry.description?.trim() || 'Time entry', projectName(entry.project_id), entry.project_id, restore),
  });
  const { timeEntries } = timeTracking;

  const getTimeEntriesByProject = (projectId: string) =>
    timeEntries.filter(te => te.project_id === projectId);

  // API Key CRUD
  const addApiKeyAction = async (name: string, scopes: string[], expiresInDays?: number | null): Promise<string | undefined> =>
    (await createApiKeyAction(name, scopes, expiresInDays))?.secret;

  const createApiKeyAction = async (name: string, scopes: string[], expiresInDays?: number | null): Promise<{ key: ApiKey; secret: string } | undefined> => {
    if (skipSupabase) return undefined;

    try {
      const response = await fetch('/api/workspace/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, scopes, ...(expiresInDays !== undefined ? { expires_in_days: expiresInDays } : {}) }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Failed to create API key');
      const { key, secret } = payload.data as { key: ApiKey; secret: string };
      setApiKeys(prev => [key, ...prev]);
      notify(adminMemberIds(), `New API key created: "${name}"`, `${actorName()} generated an API key.`, '/settings/developers#api-keys', 'member', null, 'api_keys');
      return { key, secret };
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Failed to create API key');
      return undefined;
    }
  };

  const revocations = useRef(new Set<string>());
  const revokeApiKeyAction = async (id: string) => {
    if (revocations.current.has(id)) return false;
    const existing = apiKeys.find(k => k.id === id);
    if (skipSupabase) {
      setApiKeys(keys => keys.map(k => k.id === id ? { ...k, revoked_at: new Date().toISOString() } : k));
      return true;
    }

    revocations.current.add(id);
    try {
      const response = await fetch(`/api/workspace/api-keys/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Failed to revoke API key');
      const revoked = payload.data as ApiKey;
      // Keys it made (and keys it replaced) go with it: mark each one the server revoked.
      const cascaded = new Set<string>(Array.isArray(payload.revoked_ids) ? payload.revoked_ids : []);
      const at = revoked.revoked_at ?? new Date().toISOString();
      setApiKeys(keys => keys.map(k => k.id === id ? { ...k, ...revoked } : cascaded.has(k.id) ? { ...k, revoked_at: k.revoked_at ?? at } : k));
      if (existing) {
        notify(adminMemberIds(), `API key revoked: "${existing.name}"`, `${actorName()} revoked an API key.`, '/settings/developers#api-keys', 'member', null, 'api_keys');
      }
      return true;
    } catch {
      toast('error', 'Could not confirm revocation. Refresh before trying again.');
      return false;
    } finally {
      revocations.current.delete(id);
    }
  };

  const updateApiKeyAction = async (id: string, changes: { name?: string; scopes?: string[] }): Promise<ApiKey | undefined> => {
    if (skipSupabase) return undefined;
    const response = await fetch(`/api/workspace/api-keys/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Failed to update API key');
    const updated = payload.data as ApiKey;
    setApiKeys(keys => keys.map(k => k.id === id ? updated : k));
    notify(adminMemberIds(), `API key edited: "${updated.name}"`, `${actorName()} changed an API key's name or scopes.`, '/settings/developers#api-keys', 'member', null, 'api_keys');
    return updated;
  };

  const keyWrite = async <T,>(path: string, body: Record<string, unknown>, failure: string): Promise<T> => {
    if (skipSupabase) throw new Error('This is a demo: no real key is changed.');
    const response = await fetch(`/api/workspace/api-keys/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || failure);
    return payload.data as T;
  };

  const replaceApiKeyAction = async (id: string, stopOldNow: boolean) => {
    const made = await keyWrite<{ secret: string; prefix: string; expires_at: string | null; old_stopped: boolean }>(
      `${encodeURIComponent(id)}/replace`, { stop_old_now: stopOldNow }, 'Could not replace the key.');
    // Stopped at once: the key carries its new secret already.
    if (made.old_stopped) setApiKeys(keys => keys.map(k => k.id === id ? { ...k, key_prefix: made.prefix, expires_at: made.expires_at } : k));
    invalidateTables(['api_keys']);
    const name = apiKeys.find(k => k.id === id)?.name;
    notify(adminMemberIds(), name ? `API key replaced: "${name}"` : 'API key replaced', `${actorName()} replaced an API key.`, '/settings/developers#api-keys', 'member', null, 'api_keys');
    return made;
  };

  const finishKeyReplaceAction = async (id: string, keep: 'new' | 'old') => {
    await keyWrite(`${encodeURIComponent(id)}/replace/finish`, { keep }, 'Could not change the key.');
  };

  const setApiKeyPausedAction = async (id: string, paused: boolean): Promise<ApiKey> => {
    const prev = apiKeys;
    const at = new Date().toISOString();
    const existing = apiKeys.find(k => k.id === id);
    setApiKeys(keys => keys.map(k => k.id === id ? { ...k, paused_at: paused ? k.paused_at ?? at : null, state: paused ? 'paused' : 'active' } : k));
    if (skipSupabase) return { ...(existing as ApiKey), paused_at: paused ? at : null, state: paused ? 'paused' : 'active' };
    try {
      const response = await fetch(`/api/workspace/api-keys/${encodeURIComponent(id)}/${paused ? 'pause' : 'resume'}`, { method: 'POST' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = typeof payload.error === 'string' ? payload.error : payload.error?.message;
        throw new Error(message || (paused ? 'Could not pause the key.' : 'Could not resume the key.'));
      }
      const updated = payload.data as ApiKey;
      setApiKeys(keys => keys.map(k => k.id === id ? { ...k, ...updated } : k));
      return updated;
    } catch (err) {
      setApiKeys(rollbackScope(prev, k => k.id === id));
      throw err;
    }
  };

  // Project Goal CRUD
  const addGoalAction = async (goal: { project_id: string; title: string; description?: string; target_date?: string | null; status?: string }): Promise<ProjectGoal | undefined> => {
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    const optimistic: ProjectGoal = {
      id: optimisticId,
      project_id: goal.project_id,
      title: goal.title,
      description: goal.description || '',
      target_date: goal.target_date || null,
      status: (goal.status as ProjectGoal['status']) || 'active',
      created_by: teamMemberId,
      archived_at: null,
      created_at: now,
      updated_at: now,
    };

    setProjectGoals(prev => [optimistic, ...prev]);
    if (skipSupabase) return optimistic;

    try {
      const newGoal = await insertGoalQuery(supabase, { ...goal, created_by: teamMemberId });
      setProjectGoals(prev => prev.map(g => g.id === optimisticId ? newGoal : g));

      const project = projects.find(p => p.id === goal.project_id);
      notify(adminMemberIds(), `New goal for "${project?.name || 'project'}"`, `${actorName()} created goal "${goal.title}".`, '/agent', 'goal', newGoal.id, 'agent_goals');

      return newGoal;
    } catch (err) {
      setProjectGoals(prev => prev.filter(g => g.id !== optimisticId));
      toast('error', 'Failed to create goal');
      return undefined;
    }
  };

  const updateGoalAction = async (id: string, updates: Partial<ProjectGoal>) => {
    const prev = projectGoals;
    const goal = projectGoals.find(g => g.id === id);
    setProjectGoals(g => g.map(gl =>
      gl.id === id ? { ...gl, ...updates, updated_at: new Date().toISOString() } : gl
    ));
    if (skipSupabase) return;

    try {
      await patchGoalQuery(supabase, id, updates);

      if (goal) {
        notify(adminMemberIds(), `Goal "${goal.title}" updated`, `${actorName()} updated the goal.`, '/agent', 'goal', id, 'agent_goals');
      }
    } catch (err) {
      setProjectGoals(rollbackScope(prev, gl => gl.id === id));
      toast('error', 'Failed to update goal');
    }
  };

  const archiveGoalAction = async (id: string) => {
    const prev = projectGoals;
    const goal = projectGoals.find(g => g.id === id);
    setProjectGoals(g => g.filter(gl => gl.id !== id));
    if (skipSupabase) return;

    try {
      await archiveGoalQuery(supabase, id);

      if (goal) {
        notify(adminMemberIds(), `Goal "${goal.title}" archived`, `${actorName()} archived the goal.`, '/agent', 'goal', id, 'agent_goals');
      }
    } catch (err) {
      setProjectGoals(rollbackScope(prev, gl => gl.id === id));
      toast('error', 'Failed to archive goal');
    }
  };

  // Task Suggestion review actions
  // An approved suggestion an agent made from an email: the server links the
  // email to the new task (the browser may not). Bookkeeping: the approval
  // stands whatever happens here.
  const linkSuggestionEmails = (approved: TaskSuggestion[]) => {
    for (const suggestion of approved) {
      if (!(suggestion.metadata as Record<string, unknown> | null)?.message_id || !suggestion.converted_task_id) continue;
      void fetch(`/api/workspace/task-suggestions/${suggestion.id}/link-email`, { method: 'POST' })
        .then((response) => { if (!response.ok) console.error('[suggestions] linking the email failed:', response.status); })
        .catch((error) => console.error('[suggestions] linking the email failed:', error));
    }
  };

  // The agent a suggestion's ai_ready task goes to when nobody is named.
  // An ai_ready task nobody is assigned to is invisible to the dev agent's
  // pickup filter and strands in todo forever (observed live: a bulk
  // approve created 8 such tasks). The approve modal preselects the dev
  // agent; every other path through here must apply the same default,
  // found by role plus title, never by name. Mirrors the readiness
  // resolution in approveTaskSuggestionQuery.
  const withDevAgentDefault = (suggestion: TaskSuggestion, taskOverrides: SuggestionTaskOverrides): SuggestionTaskOverrides => {
    if (taskOverrides.assigned_to !== undefined) return taskOverrides;
    const recommended = (suggestion.metadata as Record<string, unknown> | null)?.ai_readiness_recommendation;
    const resolvedReadiness =
      taskOverrides.ai_readiness !== undefined
        ? taskOverrides.ai_readiness
        : recommended === 'ai_ready' || recommended === 'human_only'
          ? recommended
          : null;
    if (resolvedReadiness !== 'ai_ready') return taskOverrides;
    const agents = team.filter(m => m.role === 'agent');
    const devAgent =
      agents.find(m => /develop|engineer/i.test(m.title || '')) ??
      (agents.length === 1 ? agents[0] : undefined);
    return devAgent ? { ...taskOverrides, assigned_to: devAgent.id } : taskOverrides;
  };
  const reviewedPatch = (status: TaskSuggestion['status'], reviewedBy: string) => ({ status, reviewed_by: reviewedBy, reviewed_at: new Date().toISOString() });
  /** Each suggestion's last decline, reject or request for info still landing: resolves whether it was kept. */
  const reviewWrites = useRef(new Map<string, Promise<boolean>>());
  /** A reject's lesson still being written, so an Undo deactivates it only once it exists. */
  const lessonWrites = useRef(new Map<string, Promise<unknown>>());
  /** Suggestions being put back by Undo: a review save landing meanwhile does not show the review again. */
  const undoing = useRef(new Set<string>());
  const unlessUndoing = (updated: TaskSuggestion) => (s: TaskSuggestion[]) =>
    undoing.current.has(updated.id) ? s : s.map(sug => sug.id === updated.id ? updated : sug);
  /** What a refused review says after "Could not ...": the server's words, else a plain retry line. */
  const reviewFailureWords = (err: unknown) => {
    const words = agentRefusalWords(err) ?? (err instanceof Error && err.message ? err.message : '');
    if (!words || words === 'Failed to fetch') return 'Check your connection and try again.';
    return /[.!?]$/.test(words) ? words : `${words}.`;
  };

  // Approving shows at once and goes through the outbox (one server call);
  // what the server answers lands through the handler registered below.
  const approveSuggestionAction = async (
    id: string,
    taskOverrides: SuggestionTaskOverrides,
    reviewedBy: string
  ) => {
    const suggestion = taskSuggestions.find(s => s.id === id);
    if (!suggestion) return false;
    const overrides = withDevAgentDefault(suggestion, taskOverrides);
    if (skipSupabase) {
      setTaskSuggestions(s => s.map(sug => sug.id === id ? { ...sug, ...reviewedPatch('approved', reviewedBy) } : sug));
      return true;
    }
    enqueue({
      kind: SUGGESTION_OUTBOX_KIND, action: 'approve', targets: [id], url: suggestionApproveUrl(id), body: overrides,
      patch: { [id]: reviewedPatch('approved', reviewedBy) }, label: 'Approve',
    });
    return true;
  };

  const approveSuggestionBundleAction = async (
    ids: string[],
    overrides: { title?: string; priority?: string; assigned_to?: string | null; due_date?: string | null; task_type?: string | null; ai_readiness?: AiReadiness | null },
    reviewedBy: string
  ) => {
    const members = taskSuggestions.filter(s => ids.includes(s.id));
    if (members.length < 2) return false;

    // Same dev-agent defaulting as single approval: an ai_ready task nobody
    // is assigned to strands in todo forever.
    if (overrides.assigned_to === undefined && overrides.ai_readiness === 'ai_ready') {
      const agents = team.filter(m => m.role === 'agent');
      const devAgent =
        agents.find(m => /develop|engineer/i.test(m.title || '')) ??
        (agents.length === 1 ? agents[0] : undefined);
      if (devAgent) overrides = { ...overrides, assigned_to: devAgent.id };
    }

    setTaskSuggestions(s => s.map(sug =>
      ids.includes(sug.id) ? { ...sug, status: 'approved' as const, reviewed_by: reviewedBy, reviewed_at: new Date().toISOString() } : sug
    ));
    if (skipSupabase) return true;

    try {
      const result = await approveTaskSuggestionBundleQuery(supabase, ids, overrides, reviewedBy);
      linkSuggestionEmails(result.suggestions);
      const updatedById = new Map(result.suggestions.map(u => [u.id, u]));
      setTaskSuggestions(s => s.map(sug => updatedById.get(sug.id) ?? sug));
      setTasks(prev => [result.task, ...prev]);
      if (result.skipped.length) {
        toast('error', `${result.skipped.length} suggestion(s) were already reviewed and stayed out of the bundle`);
      }
      kickWorkWebhooks();
      return true;
    } catch (err) {
      setTaskSuggestions(s => s.map(sug => {
        const original = members.find(m => m.id === sug.id);
        return original ?? sug;
      }));
      toast('error', `Could not approve the ${members.length} suggestions as one task. ${reviewFailureWords(err)}`);
      // Someone else may have reviewed them meanwhile: show them as the server has them.
      void refreshSlice('suggestions');
      return false;
    }
  };

  const bundleSuggestionsAction = async (ids: string[]) => {
    const members = taskSuggestions.filter(s => ids.includes(s.id) && s.status === 'pending');
    if (members.length < 2) return false;
    if (new Set(members.map(m => m.project_id)).size !== 1) {
      toast('error', 'Bundles cannot cross projects');
      return false;
    }
    const key = members.find(m => m.bundle_key)?.bundle_key ?? clientUuid();
    setTaskSuggestions(s => s.map(sug => ids.includes(sug.id) ? { ...sug, bundle_key: key } : sug));
    if (skipSupabase) return true;
    try {
      for (const m of members) {
        await patchTaskSuggestionQuery(supabase, m.id, { bundle_key: key });
      }
      return true;
    } catch {
      setTaskSuggestions(s => s.map(sug => {
        const original = members.find(m => m.id === sug.id);
        return original ?? sug;
      }));
      toast('error', 'Failed to bundle suggestions');
      return false;
    }
  };

  const unbundleSuggestionAction = async (id: string) => {
    const suggestion = taskSuggestions.find(s => s.id === id);
    if (!suggestion) return false;
    // metadata.unbundled is the marker an auditing agent respects: a manual
    // unbundle is final, never re-proposed into a bundle.
    const nextMetadata = { ...((suggestion.metadata || {}) as Record<string, unknown>), unbundled: true };
    setTaskSuggestions(s => s.map(sug => sug.id === id ? { ...sug, bundle_key: null, metadata: nextMetadata } : sug));
    if (skipSupabase) return true;
    try {
      await patchTaskSuggestionQuery(supabase, id, { bundle_key: null, metadata: nextMetadata as TaskSuggestion['metadata'] });
      return true;
    } catch {
      setTaskSuggestions(s => s.map(sug => sug.id === id ? suggestion : sug));
      toast('error', 'Failed to unbundle');
      return false;
    }
  };

  // A quiet decline (no lesson for the agent): at once, through the outbox's bulk route.
  const declineSuggestionAction = async (id: string, reviewedBy: string) => {
    const suggestion = taskSuggestions.find(s => s.id === id);
    if (!suggestion) return false;
    if (skipSupabase) {
      setTaskSuggestions(s => s.map(sug => sug.id === id ? { ...sug, ...reviewedPatch('declined', reviewedBy) } : sug));
      return true;
    }
    const { result } = enqueue({
      kind: SUGGESTION_OUTBOX_KIND, action: 'dismiss', targets: [id], url: SUGGESTIONS_BULK_URL, bulk: true,
      body: { action: 'dismiss', ids: [id] }, patch: { [id]: reviewedPatch('declined', reviewedBy) }, label: 'Decline',
    });
    reviewWrites.current.set(id, result.then(outcome => itemLanded(outcome, id)));
    return true;
  };

  // Shows at once; the one write runs behind it and the lesson after it. A
  // refusal puts the row back and says what failed.
  const rejectSuggestionAction = async (id: string, reason: string | undefined, reviewedBy: string) => {
    const suggestion = taskSuggestions.find(s => s.id === id);
    if (!suggestion) return false;

    setTaskSuggestions(s => s.map(sug =>
      sug.id === id ? { ...sug, status: 'rejected' as const, reviewed_by: reviewedBy, reviewed_at: new Date().toISOString(), rejection_reason: reason || null } : sug
    ));
    if (skipSupabase) return true;

    const write = (async () => {
      try {
        const updated = await rejectTaskSuggestionQuery(supabase, id, reason, reviewedBy);
        setTaskSuggestions(unlessUndoing(updated));
        // The rejection becomes a lesson in the project's context, through the app's route (audited).
        // An Undo waits for it, so the lesson it deactivates exists by then.
        lessonWrites.current.set(id, sendJson(`/api/workspace/task-suggestions/${id}/lesson`, reason ? { reason } : {})
          .then(() => invalidateTables(['project_context']), (err: unknown) => console.error('[reject] Failed to create lesson_learned context entry:', err)));
        kickWorkWebhooks();
        return true;
      } catch (err) {
        if (err instanceof Error && err.message === 'Suggestion has already been reviewed') {
          // Lost a review race: sync this row to the server's actual state
          const { data } = await supabase.from('task_suggestions').select('*').eq('id', id).maybeSingle();
          if (data) setTaskSuggestions(s => s.map(sug => sug.id === id ? data as TaskSuggestion : sug));
          toast('error', `"${suggestion.title}" was already reviewed by someone else`);
          return false;
        }
        // Revert only this suggestion so bulk rejects don't undo earlier items
        setTaskSuggestions(s => s.map(sug => sug.id === id ? suggestion : sug));
        toast('error', `Could not reject "${suggestion.title}". ${reviewFailureWords(err)}`);
        return false;
      }
    })();
    reviewWrites.current.set(id, write);
    return write;
  };

  const requestInfoOnSuggestionAction = async (id: string, infoRequest: string, reviewedBy: string) => {
    const suggestion = taskSuggestions.find(s => s.id === id);
    if (!suggestion) return false;
    setTaskSuggestions(s => s.map(sug =>
      sug.id === id ? { ...sug, status: 'needs_info' as const, reviewed_by: reviewedBy, reviewed_at: new Date().toISOString(), info_request: infoRequest } : sug
    ));
    if (skipSupabase) return true;

    const write = (async () => {
      try {
        const updated = await requestInfoTaskSuggestionQuery(supabase, id, infoRequest, reviewedBy);
        setTaskSuggestions(unlessUndoing(updated));
        return true;
      } catch (err) {
        setTaskSuggestions(s => s.map(sug => sug.id === id ? suggestion : sug));
        toast('error', `Could not ask for more info on "${suggestion.title}". ${reviewFailureWords(err)}`);
        return false;
      }
    })();
    reviewWrites.current.set(id, write);
    return write;
  };

  const undoSuggestionReviewAction = async (before: TaskSuggestion): Promise<boolean> => {
    const id = before.id;
    const restore = {
      status: before.status,
      reviewed_by: before.reviewed_by ?? null,
      reviewed_at: before.reviewed_at ?? null,
      rejection_reason: before.rejection_reason ?? null,
      info_request: before.info_request ?? null,
    } as Partial<TaskSuggestion>;
    // A decline that has not left yet is simply taken back.
    const waiting = findWaiting(id, 'dismiss');
    if (waiting && cancelOutboxEntry(waiting.key)) return true;
    setTaskSuggestions(s => s.map(sug => sug.id === id ? { ...sug, ...restore } : sug));
    if (skipSupabase) return true;
    undoing.current.add(id);
    try {
      // After the review's own save: undoing before it lands would be overwritten by it.
      const landed = await (reviewWrites.current.get(id) ?? Promise.resolve(true));
      // Refused, it is already back as it was.
      if (!landed) return true;
      const updated = await patchTaskSuggestionQuery(supabase, id, restore);
      setTaskSuggestions(s => s.map(sug => sug.id === id ? updated : sug));
      // A reject taught the agent a lesson: it goes with the reject.
      const lesson = lessonWrites.current.get(id);
      if (lesson) {
        lessonWrites.current.delete(id);
        await lesson;
        sendJson(`/api/workspace/task-suggestions/${id}/lesson`, {}, 'DELETE')
          .then(() => invalidateTables(['project_context']), (err: unknown) => console.error('[undo] Failed to deactivate lesson_learned entry:', err));
      }
      return true;
    } catch (err) {
      void refreshSlice('suggestions');
      toast('error', `Could not undo on "${before.title}". ${reviewFailureWords(err)}`);
      return false;
    } finally {
      undoing.current.delete(id);
    }
  };

  const updateSuggestionAction = async (id: string, updates: Partial<TaskSuggestion>): Promise<boolean> => {
    const prev = taskSuggestions;
    const suggestion = taskSuggestions.find(s => s.id === id);
    setTaskSuggestions(s => s.map(sug =>
      sug.id === id ? { ...sug, ...updates, updated_at: new Date().toISOString() } : sug
    ));
    if (skipSupabase) return true;

    try {
      const updated = await patchTaskSuggestionQuery(supabase, id, updates);
      setTaskSuggestions(s => s.map(sug => sug.id === id ? updated : sug));

      // If reopening a rejected suggestion, deactivate the lesson_learned entry (a declined one recorded none)
      if (suggestion && suggestion.status === 'rejected' && updates.status === 'pending') {
        sendJson(`/api/workspace/task-suggestions/${id}/lesson`, {}, 'DELETE')
          .then(() => invalidateTables(['project_context']), (err: unknown) => console.error('[reopen] Failed to deactivate lesson_learned entry:', err));
      }

      return true;
    } catch (err) {
      setTaskSuggestions(rollbackScope(prev, sug => sug.id === id));
      toast('error', 'Failed to update suggestion');
      return false;
    }
  };

  // What the server answers for an approval or decline lands here, also for
  // one replayed after a reload (the handler reads the newest setters).
  const suggestionLanding = useRef({ setTaskSuggestions, setTasks, refreshSlice });
  suggestionLanding.current = { setTaskSuggestions, setTasks, refreshSlice };
  useEffect(() => {
    const tasksToRead = new Set<string>();
    /** Answers whether the task it made still has to be read (the answer carried only its id). */
    const land = (data: unknown): boolean => {
      const h = suggestionLanding.current;
      const answer = (data ?? {}) as { status?: string; agent_name?: string | null; suggestion?: TaskSuggestion; task?: Partial<Task> & { id: string } };
      if (answer.status === 'awaiting_approval') {
        toast('info', `Sent to ${answer.agent_name ? `${answer.agent_name}'s` : "the agent's"} managers to approve`);
        void h.refreshSlice('suggestions');
        return false;
      }
      const saved = answer.suggestion;
      // The server links its email to the task in the same transaction.
      if (saved?.id) h.setTaskSuggestions(s => s.map(sug => sug.id === saved.id ? saved : sug));
      const task = answer.task;
      if (task?.id && typeof task.title === 'string') {
        h.setTasks(prev => prev.some(t => t.id === task.id) ? prev : [task as Task, ...prev]);
        return false;
      }
      return !!task?.id;
    };
    registerOutboxKind(SUGGESTION_OUTBOX_KIND, {
      // Waiting on the agent's managers (202, ask first): nothing made, it stays pending.
      itemHeld: (_entry, result) => {
        toast('info', result.error || "Sent to the agent's managers to approve");
        void suggestionLanding.current.refreshSlice('suggestions');
      },
      // A bulk answer reads the tasks once, after its last item.
      itemDone: (entry, result) => { if (land(result)) tasksToRead.add(entry.key); },
      done: (entry, data) => {
        // The routes kick webhooks themselves.
        if ((!entry.bulk && land(data)) || tasksToRead.delete(entry.key)) void suggestionLanding.current.refreshSlice('tasks');
      },
      handled: () => {
        void suggestionLanding.current.refreshSlice('suggestions');
        toast('info', 'This suggestion was already reviewed by someone else');
      },
    });
  }, []);

  // Many at once: one request, each shown approved now; one refused fails on its own row.
  const bulkSuggestionAction = (action: 'approve' | 'dismiss', ids: string[]) => {
    const reviewedBy = teamMemberId || '';
    const chosen = taskSuggestions.filter(s => ids.includes(s.id) && (s.status === 'pending' || s.status === 'needs_info'));
    if (!chosen.length) return 0;
    const status = action === 'approve' ? 'approved' as const : 'declined' as const;
    if (skipSupabase) {
      setTaskSuggestions(s => s.map(sug => chosen.some(c => c.id === sug.id) ? { ...sug, ...reviewedPatch(status, reviewedBy) } : sug));
      return chosen.length;
    }
    // The bulk route takes no overrides: one that needs the dev agent as its
    // assignee (ai_ready, nobody named) goes on its own with it.
    const own = action === 'approve' ? chosen.filter(c => withDevAgentDefault(c, {}).assigned_to) : [];
    for (const c of own) void approveSuggestionAction(c.id, {}, reviewedBy);
    const rest = chosen.filter(c => !own.includes(c));
    for (let i = 0; i < rest.length; i += 100) {
      const part = rest.slice(i, i + 100);
      const { result } = enqueue({
        kind: SUGGESTION_OUTBOX_KIND, action, targets: part.map(c => c.id), url: SUGGESTIONS_BULK_URL, bulk: true,
        body: { action, ids: part.map(c => c.id) },
        patch: Object.fromEntries(part.map(c => [c.id, reviewedPatch(status, reviewedBy)])),
        label: action === 'approve' ? `Approve ${part.length}` : `Decline ${part.length}`,
      });
      // So a decline can be undone: Undo waits for this, and the first one cancels the shared entry while it waits to leave.
      if (action === 'dismiss') for (const c of part) reviewWrites.current.set(c.id, result.then(outcome => itemLanded(outcome, c.id)));
    }
    return chosen.length;
  };
  const bulkApproveSuggestionsAction = async (ids: string[]) => bulkSuggestionAction('approve', ids);

  // Each row shows rejected at once; the writes go side by side, each rolling back on its own.
  const bulkRejectSuggestionsAction = async (ids: string[], reason?: string) => {
    const results = await Promise.all(ids.map(id => rejectSuggestionAction(id, reason, teamMemberId || '')));
    return results.filter(Boolean).length;
  };

  const bulkDeclineSuggestionsAction = async (ids: string[]) => bulkSuggestionAction('dismiss', ids);

  // Agent helpers
  // ── Reminders ────────────────────────────────────────────────
  // Anyone may write their own; a shared one needs access to its task or
  // project (RLS). The id is made here so the optimistic row and the saved
  // row are the same row. A task moved to done closes its reminders in the
  // database, and the reminders slice refetches on that change.
  const addReminderAction = async (fields: ReminderFields): Promise<Reminder | undefined> => {
    if (!teamMemberId) return undefined;
    const id = clientUuid();
    const now = new Date().toISOString();
    const task = fields.task_id ? tasks.find(t => t.id === fields.task_id) : undefined;
    const optimistic: Reminder = {
      id,
      title: fields.title.trim(),
      notes: fields.notes ?? '',
      remind_on: fields.remind_on ?? null,
      remind_at: fields.remind_on ? fields.remind_at ?? null : null,
      owner_id: fields.owner_id ?? teamMemberId,
      project_id: task?.project_id ?? fields.project_id ?? null,
      task_id: fields.task_id ?? null,
      status: 'open',
      completed_at: null,
      completed_by: null,
      closed_by_task: false,
      notified_at: null,
      source: 'manual',
      created_by: teamMemberId,
      created_at: now,
      updated_at: now,
    };
    setReminders(prev => [...prev, optimistic]);
    if (skipSupabase) return optimistic;
    try {
      const saved = await insertReminderQuery(supabase, {
        id,
        title: optimistic.title,
        notes: optimistic.notes,
        remind_on: optimistic.remind_on,
        remind_at: optimistic.remind_at,
        owner_id: optimistic.owner_id,
        project_id: optimistic.project_id,
        task_id: optimistic.task_id,
      });
      setReminders(prev => prev.map(r => r.id === id ? saved : r));
      return saved;
    } catch (err) {
      console.error('Failed to add reminder:', err);
      setReminders(prev => prev.filter(r => r.id !== id));
      toast('error', 'Could not add the reminder');
      return undefined;
    }
  };

  const updateReminderAction = async (id: string, updates: Partial<ReminderFields>) => {
    const before = reminders;
    const now = new Date().toISOString();
    // A reminder with no date has no time either.
    const patch: Partial<ReminderFields> = 'remind_on' in updates && !updates.remind_on
      ? { ...updates, remind_at: null }
      : { ...updates };
    // A new owner was never rung: clearing notified_at takes the old owner's
    // bell away (the notification trigger) and lets the next run ring them.
    const current = reminders.find(r => r.id === id);
    if (updates.owner_id && current && updates.owner_id !== current.owner_id) patch.notified_at = null;
    setReminders(prev => prev.map(r => {
      if (r.id !== id) return r;
      const next: Reminder = { ...r, ...patch, updated_at: now };
      if (patch.status === 'done' && r.status !== 'done') {
        next.completed_at = now;
        next.completed_by = teamMemberId;
      } else if (patch.status === 'open') {
        next.completed_at = null;
        next.completed_by = null;
        next.closed_by_task = false;
      }
      return next;
    }));
    if (skipSupabase) return;
    try {
      const saved = await patchReminderQuery(supabase, id, patch);
      setReminders(prev => prev.map(r => r.id === id ? saved : r));
    } catch (err) {
      console.error('Failed to update reminder:', err);
      setReminders(rollbackScope(before, r => r.id === id));
      toast('error', 'Could not update the reminder');
    }
  };

  const loadTrash = async (): Promise<TrashItem[]> => {
    if (skipSupabase) {
      // A record whose project is in Trash too comes back after its project.
      const trashedProjects = new Set(demoTrash.current.filter(entry => entry.item.record_type === 'projects').map(entry => entry.item.id));
      const inTrash = new Set(demoTrash.current.map(entry => `${entry.item.record_type}:${entry.item.id}`));
      const parentBlocker = { tasks: 'Restore the task it belongs to first.', leads: 'Restore the lead it belongs to first.', portal_updates: 'Restore the portal update it belongs to first.' };
      return demoTrash.current.map(({ item, parent }) => ({
        ...item,
        blocker: item.record_type !== 'projects' && item.project_id && trashedProjects.has(item.project_id)
          ? 'Restore the project it belongs to first.'
          : parent && inTrash.has(`${parent.type}:${parent.id}`) ? parentBlocker[parent.type] : null,
      }));
    }
    return fetchTrash(supabase);
  };

  const restoreRecord = async (recordType: string, id: string): Promise<boolean> => {
    if (!(TRASH_TABLES as readonly string[]).includes(recordType)) return false;
    if (skipSupabase) {
      const entry = demoTrash.current.find(e => e.item.record_type === recordType && e.item.id === id);
      if (!entry) {
        toast('error', NO_LONGER_IN_TRASH);
        return false;
      }
      // The Trash page only offers Restore once the blocker clears; this keeps
      // a stale page from restoring a child into a parent that is not back.
      const blocker = (await loadTrash()).find(item => item.record_type === recordType && item.id === id)?.blocker;
      if (blocker) {
        toast('error', blocker);
        return false;
      }
      entry.putBack();
      demoTrash.current = demoTrash.current.filter(e => e !== entry);
      return true;
    }
    try {
      await restoreFromTrash(supabase, recordType as TrashTable, id);
    } catch (err) {
      toast('error', !(err instanceof TrashError) || err.reason === 'invalid' ? 'Failed to restore'
        : err.reason === 'not_found' ? NO_LONGER_IN_TRASH : err.message);
      return false;
    }
    // Live sync would catch up on its own; refetch now so it shows at once.
    invalidateTables([recordType, 'trash_events']);
    await Promise.all(trashSlices(recordType).map(slice => refreshSlice(slice)));
    return true;
  };

  // Only my tasks (assigned to me, made by me, or I commented) and only
  // since I joined: lib/task-unread holds the rule.
  const unreadViewer = { memberId: teamMemberId, joinedAt: team.find((m) => m.id === teamMemberId)?.created_at ?? null };
  const taskUnread = (task: Task): 'new' | 'updated' | null => {
    if (skipSupabase || !seenTaskIds) return null;
    const parent = task.parent_task_id ? taskById.get(task.parent_task_id) : undefined;
    return taskUnreadFor(task, unreadViewer, { seen: seenTaskIds.has(task.id), update: taskUpdates.get(task.id), parent });
  };

  const getTaskUpdate = (taskId: string) => taskUpdates.get(taskId);

  // Read at once here; the views and updates live sync then confirms it.
  const markReadLocally = (taskIds: string[]) => {
    setSeenTaskIds((prev) => (prev ? new Set([...prev, ...taskIds]) : prev));
    setTaskUpdates((prev) => {
      if (!taskIds.some((id) => prev.has(id))) return prev;
      const next = new Map(prev);
      taskIds.forEach((id) => next.delete(id));
      return next;
    });
  };

  const markTaskSeen = (taskId: string) => {
    if (skipSupabase || !seenTaskIds) return;
    markReadLocally([taskId]);
    // Every open moves the look forward. Best effort: a failed write only
    // means the task shows as unread again next load.
    markTaskSeenQuery(supabase, taskId).catch((error) => console.warn('[tasks] could not mark a task seen', error));
  };

  const markTasksSeen = async (taskIds: string[]) => {
    if (skipSupabase || !seenTaskIds || taskIds.length === 0) return;
    markReadLocally(taskIds);
    try {
      await markTasksSeenQuery(supabase, taskIds);
    } catch (error) {
      console.error('[tasks] could not mark tasks read', error);
      toast('error', 'Could not mark those tasks read');
      void refreshSlice('taskUpdates');
    }
  };

  const deleteReminderAction = async (id: string): Promise<boolean> => {
    const before = reminders;
    setReminders(prev => prev.filter(r => r.id !== id));
    if (skipSupabase) {
      const reminder = before.find(r => r.id === id);
      trashInDemo('reminders', id, reminder?.title ?? 'Reminder', projectName(reminder?.project_id), reminder?.project_id ?? null,
        () => setReminders(rollbackScope(before, r => r.id === id)));
      return true;
    }
    try {
      await deleteReminderQuery(supabase, id);
      return true;
    } catch (err) {
      console.error('Failed to delete reminder:', err);
      setReminders(rollbackScope(before, r => r.id === id));
      toast('error', 'Could not delete the reminder');
      return false;
    }
  };

  const getGoalsByProject = (projectId: string) => projectGoals.filter(g => g.project_id === projectId);
  const getSuggestionsByGoal = (goalId: string) => taskSuggestions.filter(s => s.goal_id === goalId);

  // <name> only (Settings > Workspace > Projects): lists, pickers and task
  // lists offer the home project alone. The setting's read refreshes when
  // business_settings changes (live sync above), so every open screen follows.
  // The boot answer stands in until the cached read has one (a cache reset
  // during boot can drop the read's first answer), so nothing flashes.
  const modeRead = useRead(user ? projectsModeRead(isDemoMode) : null);
  const homeOnly = homeOnlyProject(modeRead.data ?? bootProjectsMode);
  const homeOnlyId = homeOnly?.id ?? null;
  // Money and time keep every project (homeOnlyScope); lists and pickers get the visible ones.
  const { visibleProjects, tasks: visibleTasks } = useMemo(() => homeOnlyScope({ projects, tasks }, homeOnlyId), [projects, tasks, homeOnlyId]);

  // Helpers
  const getProject = (id: string) => projects.find(p => p.id === id);
  // A project's tasks are its top-level ones; their subtasks hang off them.
  const getTasksByProject = (projectId: string) => visibleTasks.filter(t => t.project_id === projectId && !t.parent_task_id);
  const getTeamMember = (id: string) => team.find(m => m.id === id);
  const getContact = (id: string) => contacts.find(c => c.id === id);
  const getContactsByProject = (projectId: string) => projectContacts.filter(pc => pc.project_id === projectId);
  const getPrimaryClient = (projectId: string) => projectContacts.find(pc => pc.project_id === projectId && pc.is_primary_client);
  const getProjectsByContact = (contactId: string) => {
    const projectIds = projectContacts
      .filter(pc => pc.contact_id === contactId)
      .map(pc => pc.project_id);
    return visibleProjects.filter(p => projectIds.includes(p.id));
  };
  const getLead = (id: string) => leads.find(l => l.id === id);
  const getInteractionsByLead = (leadId: string) =>
    leadInteractions
      .filter(i => i.lead_id === leadId)
      .sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
  const getProposalsByLead = (leadId: string) =>
    leadProposals.filter(p => p.lead_id === leadId);
  const getUpcomingFollowUps = (leadId: string) =>
    leadInteractions
      .filter(i => i.lead_id === leadId && i.type === 'follow_up' && !i.completed && i.scheduled_at)
      .sort((a, b) => new Date(a.scheduled_at!).getTime() - new Date(b.scheduled_at!).getTime());
  const getFieldsByLead = (leadId: string) =>
    leadFields.filter(f => f.lead_id === leadId);
  const getLeadFieldValue = (leadId: string, fieldKey: string) => {
    const field = leadFields.find(f => f.lead_id === leadId && f.field_key === fieldKey);
    return field?.value;
  };
  const getContactsByLead = (leadId: string) => leadContacts.filter(lc => lc.lead_id === leadId);
  const getPrimaryLeadContact = (leadId: string) => leadContacts.find(lc => lc.lead_id === leadId && lc.is_primary_client);
  const getPortalSettings = (projectId: string) => portalSettings.find(ps => ps.project_id === projectId);
  const getPortalUpdates = (projectId: string) => portalUpdates.filter(pu => pu.project_id === projectId);
  const getPortalUpdateAttachments = (updateId: string) => portalUpdateAttachments.filter(a => a.update_id === updateId);
  const getCredentialsByProject = (projectId: string) => projectCredentials.filter(c => c.project_id === projectId);

  // Invoice CRUD
  const addInvoice = async (invoice: Omit<ProjectInvoice, 'id' | 'created_at' | 'updated_at'>): Promise<ProjectInvoice | undefined> => {
    const optimisticId = clientUuid();
    const now = new Date().toISOString();
    // A new invoice shows Work by task by default, as the database makes it.
    const optimistic: ProjectInvoice = { show_task_lines: true, ...invoice, id: optimisticId, created_at: now, updated_at: now };
    setProjectInvoices(prev => [optimistic, ...prev]);
    if (skipSupabase) return optimistic;

    try {
      const created = await insertProjectInvoiceQuery(supabase, invoice);
      setProjectInvoices(prev => prev.map(i => i.id === optimisticId ? created : i));
      const project = projects.find(p => p.id === invoice.project_id);
      notify(allMemberIds(), `Invoice added to "${project?.name || 'project'}"`, `${actorName()} created invoice ${invoice.invoice_number}.`, `/projects/${invoice.project_id}`, 'project', invoice.project_id, 'portal_settings');
      // A paid invoice may have enqueued a webhook event; nudge the dispatcher.
      if (created.status === 'paid') kickWebhookDispatch();
      return created;
    } catch (error) {
      console.error('Failed to create invoice:', error);
      setProjectInvoices(prev => prev.filter(i => i.id !== optimisticId));
      toast('error', 'Failed to create invoice');
      return undefined;
    }
  };

  const updateInvoice = async (id: string, updates: Partial<ProjectInvoice>): Promise<boolean> => {
    const prev = projectInvoices;
    const existing = projectInvoices.find(i => i.id === id);
    if (!existing) return false;
    setProjectInvoices(invoices =>
      invoices.map(i => i.id === id ? { ...i, ...updates, updated_at: new Date().toISOString() } : i),
    );
    if (skipSupabase) return true;

    try {
      const updated = await patchProjectInvoiceQuery(supabase, id, updates);
      setProjectInvoices(invoices => invoices.map(i => i.id === id ? updated : i));
      const project = projects.find(p => p.id === existing.project_id);
      notify(allMemberIds(), `Invoice updated on "${project?.name || 'project'}"`, `${actorName()} updated invoice ${existing.invoice_number}.`, `/projects/${existing.project_id}`, 'project', existing.project_id, 'portal_settings');
      // Paid transitions and edits to a paid invoice enqueue webhook events.
      if (updates.status !== undefined || existing.status === 'paid') kickWebhookDispatch();
      return true;
    } catch (error) {
      console.error('Failed to update invoice:', error);
      setProjectInvoices(rollbackScope(prev, i => i.id === id));
      toast('error', parsePaymentRuleError((error as { message?: string })?.message)?.text ?? 'Failed to update invoice');
      return false;
    }
  };

  const deleteInvoice = async (id: string): Promise<boolean> => {
    const prev = projectInvoices;
    const existing = projectInvoices.find(i => i.id === id);
    setProjectInvoices(invoices => invoices.filter(i => i.id !== id));
    if (skipSupabase) {
      trashInDemo('project_invoices', id, existing?.invoice_number ?? 'Invoice', projectName(existing?.project_id), existing?.project_id ?? null,
        () => setProjectInvoices(rollbackScope(prev, i => i.id === id)));
      return true;
    }

    try {
      // The invoice keeps its attached file in Trash, so a restore brings it back.
      await removeProjectInvoiceQuery(supabase, id);
      if (existing) {
        const project = projects.find(p => p.id === existing.project_id);
        notify(allMemberIds(), `Invoice moved to Trash on "${project?.name || 'project'}"`, `${actorName()} moved invoice ${existing.invoice_number} to Trash.`, `/projects/${existing.project_id}`, 'project', existing.project_id, 'portal_settings');
        // Deleting a paid invoice enqueues an invoice.deleted webhook event.
        if (existing.status === 'paid') kickWebhookDispatch();
      }
      return true;
    } catch (error) {
      setProjectInvoices(rollbackScope(prev, i => i.id === id));
      toast('error', trashFailure(error, 'Failed to delete invoice'));
      return false;
    }
  };

  // Payments: the database derives the status, so re-read the invoice after.
  const refreshInvoice = async (id: string) => {
    const fresh = await fetchProjectInvoiceQuery(supabase, id);
    if (fresh) setProjectInvoices(invoices => invoices.map(i => i.id === id ? fresh : i));
  };

  const recordInvoicePayment: AppContextType['recordInvoicePayment'] = async (invoiceId, payment) => {
    if (skipSupabase) {
      const now = new Date().toISOString();
      setProjectInvoices(invoices => invoices.map(i => i.id === invoiceId ? {
        ...i,
        payments: [...(i.payments ?? []), {
          id: clientUuid(), invoice_id: invoiceId, ...payment, external_id: null,
          recorded_via: 'app', api_key_id: null, created_by: teamMemberId ?? null, created_at: now, updated_at: now,
        }],
      } : i));
      return true;
    }
    try {
      await recordInvoicePaymentQuery(supabase, invoiceId, payment);
      await refreshInvoice(invoiceId);
      kickWebhookDispatch();
      return true;
    } catch (error) {
      console.error('Failed to record payment:', error);
      toast('error', parsePaymentRuleError((error as { message?: string })?.message)?.text ?? 'Failed to record payment');
      return false;
    }
  };

  const removeInvoicePayment: AppContextType['removeInvoicePayment'] = async (invoiceId, paymentId) => {
    if (skipSupabase) {
      setProjectInvoices(invoices => invoices.map(i => i.id === invoiceId
        ? { ...i, payments: (i.payments ?? []).filter(payment => payment.id !== paymentId) }
        : i));
      return true;
    }
    try {
      await removeInvoicePaymentQuery(supabase, paymentId);
      await refreshInvoice(invoiceId);
      kickWebhookDispatch();
      return true;
    } catch (error) {
      console.error('Failed to remove payment:', error);
      toast('error', parsePaymentRuleError((error as { message?: string })?.message)?.text ?? 'Failed to remove payment');
      return false;
    }
  };

  const getInvoicesByProject = (projectId: string) =>
    projectInvoices.filter(i => i.project_id === projectId);

  const getInvoicesByContact = (contactId: string) => {
    const contactProjectIds = projectContacts
      .filter(pc => pc.contact_id === contactId)
      .map(pc => pc.project_id);
    return projectInvoices.filter(i => contactProjectIds.includes(i.project_id));
  };

  // Business Settings (singleton)
  const updateBusinessSettings = async (
    updates: Partial<Omit<BusinessSettings, 'id' | 'created_at' | 'updated_at'>>,
  ) => {
    if (!businessSettings) return false;
    const prev = businessSettings;
    setBusinessSettings({ ...prev, ...updates, updated_at: new Date().toISOString() });
    if (skipSupabase) return true;
    try {
      const updated = await patchBusinessSettingsQuery(supabase, prev.id, updates);
      setBusinessSettings(updated);
      return true;
    } catch {
      setBusinessSettings(prev);
      toast('error', 'Failed to update business settings');
      return false;
    }
  };

  return (
    <AppContext.Provider value={{
      projects,
      visibleProjects,
      tasks: visibleTasks,
      allTasks: tasks,
      homeOnly,
      team,
      contacts,
      contactEmails,
      projectContacts,
      leads,
      leadInteractions,
      leadProposals,
      leadFields,
      leadContacts,
      activities,
      portalSettings,
      portalUpdates,
      entityFiles,
      apiKeys,
      projectCredentials,
      loading,
      invoicesLoading,
      loadErrors,
      retryFailedLoads,
      refreshData,
      filters,
      setFilters,
      viewMode,
      setViewMode,
      commsRefreshSignal,
      emailsRefreshSignal,
      addProject,
      updateProject,
      deleteProject,
      addTask,
      updateTask,
      reorderTasks,
      deleteTask,
      releaseTaskClaim,
      applyTaskMove,
      getSubtasks,
      addSubtask,
      setTaskParent,
      runTaskTemplate,
      changeTemplateRun,
      undoTemplateRunChange,
      explainTemplateRunChange,
      reportTaskDelay,
      dateQuestions,
      answerDateQuestions,
      leaveDatesWaiting,
      correctDelay,
      addCriterion,
      toggleCriterion,
      updateCriterion,
      deleteCriterion,
      addComment,
      updateComment,
      deleteComment,
      addTeamMember,
      updateTeamMember,
      deleteTeamMember,
      upsertLocalTeamMember,
      addContact,
      updateContact,
      deleteContact,
      getContactEmails,
      saveContactEmails,
      addProjectContact: addProjectContactAction,
      updateProjectContact: updateProjectContactAction,
      removeProjectContact: removeProjectContactAction,
      addLead,
      updateLead,
      deleteLead,
      convertLead: convertLeadAction,
      addLeadInteraction,
      updateLeadInteraction,
      deleteLeadInteraction,
      addLeadProposal,
      updateLeadProposal,
      deleteLeadProposal,
      setLeadField: setLeadFieldAction,
      deleteLeadField: deleteLeadFieldAction,
      addLeadContact: addLeadContactAction,
      updateLeadContact: updateLeadContactAction,
      removeLeadContact: removeLeadContactAction,
      upsertPortalSettings: upsertPortalSettingsAction,
      updatePortalSlug: updatePortalSlugAction,
      savePortalUpdate,
      deletePortalUpdate,
      getPortalUpdates,
      portalUpdateAttachments,
      getPortalUpdateAttachments,
      deletePortalUpdateAttachment,
      addEntityFile,
      renameEntityFile,
      replaceEntityFileContent,
      deleteEntityFile,
      updateEntityFileVisibility,
      getEntityFiles,
      ...timeTracking,
      getTimeEntriesByProject,
      addApiKey: addApiKeyAction,
      createApiKey: createApiKeyAction,
      revokeApiKey: revokeApiKeyAction,
      updateApiKey: updateApiKeyAction,
      replaceApiKey: replaceApiKeyAction,
      finishKeyReplace: finishKeyReplaceAction,
      setApiKeyPaused: setApiKeyPausedAction,
      projectGoals,
      taskSuggestions: shownSuggestions,
      agentActivity: agentActivityList,
      addGoal: addGoalAction,
      updateGoal: updateGoalAction,
      archiveGoal: archiveGoalAction,
      taskUnread,
      getTaskUpdate,
      markTaskSeen,
      markTasksSeen,
      reminders,
      addReminder: addReminderAction,
      updateReminder: updateReminderAction,
      deleteReminder: deleteReminderAction,
      loadTrash,
      restoreRecord,
      approveSuggestion: approveSuggestionAction,
    approveSuggestionBundle: approveSuggestionBundleAction,
    bundleSuggestions: bundleSuggestionsAction,
    unbundleSuggestion: unbundleSuggestionAction,
      rejectSuggestion: rejectSuggestionAction,
      declineSuggestion: declineSuggestionAction,
      requestInfoOnSuggestion: requestInfoOnSuggestionAction,
      undoSuggestionReview: undoSuggestionReviewAction,
      updateSuggestion: updateSuggestionAction,
      bulkApproveSuggestions: bulkApproveSuggestionsAction,
      bulkRejectSuggestions: bulkRejectSuggestionsAction,
      bulkDeclineSuggestions: bulkDeclineSuggestionsAction,
      getGoalsByProject,
      getSuggestionsByGoal,
      getProject,
      getTasksByProject,
      getTeamMember,
      getContact,
      getContactsByProject,
      getPrimaryClient,
      getProjectsByContact,
      getLead,
      getInteractionsByLead,
      getProposalsByLead,
      getUpcomingFollowUps,
      getFieldsByLead,
      getLeadFieldValue,
      getContactsByLead,
      getPrimaryLeadContact,
      addCredential,
      updateCredential,
      deleteCredential,
      shareCredential,
      revealCredential,
      getCredentialsByProject,
      projectInvoices,
      addInvoice,
      updateInvoice,
      deleteInvoice,
      recordInvoicePayment,
      removeInvoicePayment,
      getInvoicesByProject,
      getInvoicesByContact,
      businessSettings,
      employeeEarnings,
      earningsUpdating: payroll.revalidating,
      updateBusinessSettings,
      getPortalSettings,
    }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}
