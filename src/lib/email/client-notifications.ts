/**
 * Server-side orchestration for client-facing email communications.
 *
 * Supports six communication types:
 *   - portal_welcome     (manual)
 *   - project_summary    (manual)
 *   - invoice            (manual)
 *   - budget_threshold   (automated, percentage alert_mode)
 *   - dollar_interval    (automated, dollar_interval alert_mode)
 *   - budget_extended    (automated on budget change)
 *
 * Exposes preview / send / enqueue-for-approval / approve / dismiss primitives
 * plus the automation evaluators used by time-entry and project PATCH hooks.
 */

import { withInvoiceTaskContext } from '@/lib/api/invoice-task-lines';
import { getBrand } from '@/lib/brand/server';
import { getRegion } from '@/lib/region/server';
import { excludedNote } from '@/lib/format';
import { getActorClient, getServiceClient } from '@/lib/api/supabase-service';
import { currentActorVia } from '@/lib/api/request-context';
import { sendTransactional } from './send-mail';
import {
  buildPortalWelcomeEmail,
  portalWelcomeDefaults,
  type PortalWelcomeSlots,
} from './templates/client/portal-welcome';
import {
  buildProjectSummaryEmail,
  projectSummaryDefaults,
  type ProjectSummarySlots,
} from './templates/client/project-summary';
import {
  buildBudgetThresholdEmail,
  budgetThresholdDefaults,
  type BudgetThresholdSlots,
} from './templates/client/budget-threshold';
import {
  buildDollarIntervalEmail,
  dollarIntervalDefaults,
  type DollarIntervalSlots,
} from './templates/client/dollar-interval';
import {
  buildBudgetExtendedEmail,
  budgetExtendedDefaults,
  type BudgetExtendedSlots,
} from './templates/client/budget-extended';
import {
  buildInvoiceEmail,
  invoiceEmailDefaults,
  type InvoiceEmailSlots,
} from './templates/client/invoice';
import { getSiteUrl } from './templates/shared';
import { getLatestBudgetHistoryId, type BudgetType } from '@/lib/project-budget-history';
import type {
  BusinessSettings,
  ClientCommType,
  Contact,
  InvoicePayment,
  InvoiceTimeEntryAllocation,
  Project,
  ProjectInvoice,
  TeamMember,
  TimeEntry,
} from '@/lib/types';
import { buildInvoiceData } from '@/lib/invoice-pdf/buildInvoiceData';
import { InvoicePdfIntegrityError } from '@/lib/invoice-pdf/resolveInvoicePdfBilling';
import { invoicePaidTotal, invoiceTaxRate, invoiceTotal } from '@/lib/invoice-payments';
import { DEFAULT_INVOICE_PDF_OPTIONS, type InvoicePdfData, type InvoicePdfTheme } from '@/lib/invoice-pdf/types';
import { ensureLineItems, totalBillableAmount } from '@/lib/invoice-utils';
import { projectBudgetUsed } from '@/lib/invoice-summary';
import { invoiceInCurrency } from '@/lib/finance/summary';
import { clientSeesInvoice, portalBilling } from '@/lib/portal-billing';
import { billsHourly } from '@/lib/project-billing';
import { getWorkedHours, isClientBillable } from '@/lib/time-entry-utils';
import { resolveProjectHourlyRate } from '@/lib/supabase/queries';
import { projectIsLive } from '@/lib/supabase/trash';
import { enabledModuleSet, moduleEnabled } from '@/lib/modules/server';
import { moduleOffMessage } from '@/lib/api/errors';

// ─── Types ────────────────────────────────────────────────────────────────────

type AlertMode = 'percentage' | 'dollar_interval' | 'none';

export interface SendResult {
  success: boolean;
  error?: string;
  /** Why it could not go out, for a screen that can help (NO_CLIENT_EMAIL). */
  code?: RenderErrorCode;
  communicationId?: string;
  /** Invoice emails: whether the invoice now counts as sent. False only when the email went out and the update failed. */
  markedSent?: boolean;
}

/** Nobody to send to: no primary client, or no address for the project's client. */
export type RenderErrorCode = 'NO_CLIENT' | 'NO_CLIENT_EMAIL';

export interface Recipients {
  to: string[];
  cc: string[];
  bcc: string[];
}

export interface RenderedCommunication {
  to: string[];
  cc: string[];
  bcc: string[];
  contactId: string;
  subject: string;
  html: string;
  text: string;
  defaults: Record<string, string>;
  metadata: Record<string, any>;
  attachments?: RenderedAttachment[];
}

export interface RenderedAttachment {
  filename: string;
  contentType: string;
  previewUrl: string;
}

export interface RenderError {
  error: string;
  code?: RenderErrorCode;
}

/** Extra runtime context required for specific comm types. */
export interface RenderContext {
  thresholdPct?: number;
  milestone?: number;
  oldBudget?: number;
  newBudget?: number;
  oldBudgetType?: 'hours' | 'amount';
  newBudgetType?: 'hours' | 'amount';
  invoiceId?: string;
}

// ─── Recipient helpers ───────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmailList(emails: string[] | undefined): string[] {
  if (!emails) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of emails) {
    const e = (raw || '').trim();
    if (!e || !EMAIL_RE.test(e)) continue;
    const key = e.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

/**
 * Resolves the final recipient arrays for a send:
 * - If override.to is non-empty, use it (normalized). Otherwise fall back to
 *   the primary client's email as the single To.
 * - cc/bcc default to empty arrays and dedupe against To.
 */
function resolveRecipients(
  primaryEmail: string,
  override?: Partial<Recipients>,
): Recipients {
  const overrideTo = normalizeEmailList(override?.to);
  const to = overrideTo.length ? overrideTo : normalizeEmailList([primaryEmail]);
  const toSet = new Set(to.map(e => e.toLowerCase()));
  const cc = normalizeEmailList(override?.cc).filter(e => !toSet.has(e.toLowerCase()));
  const ccSet = new Set([...toSet, ...cc.map(e => e.toLowerCase())]);
  const bcc = normalizeEmailList(override?.bcc).filter(e => !ccSet.has(e.toLowerCase()));
  return { to, cc, bcc };
}

// ─── Data loaders ─────────────────────────────────────────────────────────────

interface PrimaryClient {
  contactId: string;
  name: string;
  email: string;
}

async function getPrimaryClient(projectId: string): Promise<PrimaryClient | null> {
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('project_contacts')
    .select('contact_id, contact:contacts!inner(id, name, email)')
    .eq('project_id', projectId)
    .eq('is_primary_client', true)
    // A contact in Trash is no longer the client and gets nothing.
    .is('contact.deleted_at', null)
    .limit(1)
    .maybeSingle();

  if (!data?.contact) return null;
  const c = data.contact as any;
  if (!c.email) return null;
  return { contactId: c.id, name: c.name || 'there', email: c.email };
}

/**
 * Who an invoice goes to: the project's bill to email when it has one, else
 * the primary client's own. The email is kept in that client's history, so a
 * project always needs one, with or without an address.
 */
async function getInvoiceClient(projectId: string): Promise<(PrimaryClient & { taxRate: number | null }) | RenderError> {
  const supabase = getServiceClient();
  const [{ data: project, error }, contact] = await Promise.all([
    supabase.from('projects').select('billing_email, tax_rate').eq('id', projectId).is('deleted_at', null).maybeSingle(),
    getPrimaryContactForInvoicePdf(projectId),
  ]);
  if (error || !project) return { error: error?.message || 'Project not found' };
  if (!contact) return { error: 'This project has no primary client yet', code: 'NO_CLIENT' };
  const email = normalizeEmailList([project.billing_email ?? ''])[0] ?? normalizeEmailList([contact.email ?? ''])[0];
  if (!email) return { error: 'This project has no client email address yet', code: 'NO_CLIENT_EMAIL' };
  return {
    contactId: contact.id,
    name: contact.name || 'there',
    email,
    taxRate: project.tax_rate == null ? null : Number(project.tax_rate),
  };
}

/** The invoice as its client will have it: a draft goes out as sent. */
function asSentInvoice(invoice: ProjectInvoice): ProjectInvoice {
  return invoice.status === 'draft' ? { ...invoice, status: 'sent' } : invoice;
}

/**
 * Marks the invoice an email just carried as sent. Only a draft moves, so
 * sending a sent, overdue or paid invoice again leaves it as it is. The email
 * is already out, so a failed write is tried again before it is reported.
 */
async function markInvoiceSent(invoiceId: string, triggeredBy: string | null): Promise<boolean> {
  const supabase = getActorClient(triggeredBy, currentActorVia());
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { error } = await supabase
      .from('project_invoices')
      .update({ status: 'sent' })
      .eq('id', invoiceId)
      .eq('status', 'draft')
      .is('deleted_at', null);
    if (!error) return true;
    console.error('[client-notifications] invoice emailed but not marked sent', { invoiceId, attempt, error: error.message });
    if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 200 * attempt));
  }
  return false;
}

interface PortalInfo {
  token: string;
  accentColor: string;
  logoUrl: string;
  welcomeMessage: string;
  notificationThresholds: number[];
  alertMode: AlertMode;
  dollarInterval: number | null;
  requireApproval: boolean;
  rearmThresholdsOnBudgetChange: boolean;
}

/**
 * The project's portal, or null when it has none, it is switched off, or the
 * Client portal module is off: no email then links to a portal that answers
 * 404 (invoices fall back to their no-portal form). An unreadable module
 * switch throws rather than dropping the link silently.
 */
async function getPortalInfo(projectId: string): Promise<PortalInfo | null> {
  const supabase = getServiceClient();
  if (!(await moduleEnabled(supabase, 'portal'))) return null;
  const { data } = await supabase
    .from('portal_settings')
    .select(`
      token, accent_color, logo_url, welcome_message,
      notification_thresholds, alert_mode, dollar_interval, require_alert_approval,
      rearm_thresholds_on_budget_change, enabled
    `)
    .eq('project_id', projectId)
    .maybeSingle();

  if (!data || !data.enabled) return null;
  return {
    token: data.token,
    accentColor: data.accent_color,
    logoUrl: data.logo_url,
    welcomeMessage: data.welcome_message,
    notificationThresholds: data.notification_thresholds || [50, 75, 90, 100],
    alertMode: (data.alert_mode as AlertMode) || 'percentage',
    dollarInterval: data.dollar_interval ? Number(data.dollar_interval) : null,
    requireApproval: data.require_alert_approval !== false,
    rearmThresholdsOnBudgetChange: data.rearm_thresholds_on_budget_change === true,
  };
}

function portalUrl(token: string): string {
  return `${getSiteUrl()}/portal/${token}`;
}

/** A project row as the billing rules read it. */
type ProjectRow = Project & { created_by: string | null };

async function getProject(projectId: string): Promise<ProjectRow | null> {
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('projects')
    // The whole row, so a billing column this database does not have yet is not an error.
    .select('*')
    .eq('id', projectId)
    // A project in Trash sends its client nothing.
    .is('deleted_at', null)
    .maybeSingle();
  const project = (data as ProjectRow | null) ?? null;
  if (!project || !billsHourly(project)) return project;
  const currentRate = await resolveProjectHourlyRate(
    supabase,
    project.id,
    new Date().toISOString(),
    project.hourly_rate ?? 0,
  );
  return { ...project, hourly_rate: currentRate };
}

/** Returns the team member who should approve automated emails for this project. */
async function getApprovalRecipients(project: ProjectRow): Promise<string[]> {
  if (project.created_by) return [project.created_by];
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('project_members')
    .select('member_id')
    .eq('project_id', project.id);
  return (data || []).map(r => r.member_id).filter(Boolean);
}

// ─── Hour + invoice helpers ───────────────────────────────────────────────────

/** The project's approved client time: the only hours a client is ever told about. */
async function getClientTime(projectId: string): Promise<TimeEntry[]> {
  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from('project_time_entries')
    .select('id, project_id, start_time, end_time, segments, hourly_rate, work_type, approval_status')
    .eq('project_id', projectId)
    .not('end_time', 'is', null)
    .is('deleted_at', null);
  if (error) throw error;
  return ((data ?? []) as unknown as TimeEntry[]).filter(isClientBillable);
}

/** The project's sent invoices with their payments and billed sessions: no draft, nothing cancelled. */
async function getSentInvoices(projectId: string): Promise<ProjectInvoice[]> {
  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from('project_invoices')
    .select('*, invoice_time_entry_allocations(*), invoice_payments(*)')
    .eq('project_id', projectId)
    .neq('status', 'draft')
    .neq('status', 'cancelled')
    .is('deleted_at', null)
    .is('invoice_payments.deleted_at', null);
  if (error) throw error;
  return (data ?? []).map((row) => ({
    ...row,
    amount: Number(row.amount) || 0,
    time_allocations: parseAllocations((row as UnknownRow).invoice_time_entry_allocations),
    payments: (((row as UnknownRow).invoice_payments ?? []) as InvoicePayment[])
      .map((payment) => ({ ...payment, amount: Number(payment.amount) })),
  }) as unknown as ProjectInvoice).filter(clientSeesInvoice);
}

interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

function parseLineItems(value: unknown): ProjectInvoice['line_items'] {
  return Array.isArray(value)
    ? value.map((item, index) => {
        const raw = item as Partial<ProjectInvoice['line_items'][number]>;
        return {
          id: String(raw.id || `line:${index}`),
          position: Number(raw.position) || index,
          item_type: raw.item_type === 'fixed' || raw.item_type === 'recurring' || raw.item_type === 'reimbursement'
            ? raw.item_type
            : 'hourly',
          amount: Number(raw.amount) || 0,
          description: typeof raw.description === 'string' ? raw.description : '',
          service_start_date: typeof raw.service_start_date === 'string' ? raw.service_start_date : null,
          service_end_date: typeof raw.service_end_date === 'string' ? raw.service_end_date : null,
          recurrence_frequency: raw.recurrence_frequency === 'weekly'
            || raw.recurrence_frequency === 'monthly'
            || raw.recurrence_frequency === 'quarterly'
            || raw.recurrence_frequency === 'annual'
            ? raw.recurrence_frequency
            : null,
        };
      })
    : [];
}

function parseAllocations(value: unknown): InvoiceTimeEntryAllocation[] {
  if (!Array.isArray(value)) return [];
  return value.map(row => {
    const allocation = row as Partial<InvoiceTimeEntryAllocation>;
    return {
      id: allocation.id,
      invoice_id: allocation.invoice_id,
      line_item_id: String(allocation.line_item_id || ''),
      time_entry_id: String(allocation.time_entry_id || ''),
      start_offset_hours: Number(allocation.start_offset_hours) || 0,
      allocated_hours: Number(allocation.allocated_hours) || 0,
      allocated_amount: Number(allocation.allocated_amount) || 0,
      created_at: allocation.created_at,
    };
  });
}

type UnknownRow = Record<string, unknown>;

function hydrateInvoiceRow(row: UnknownRow): ProjectInvoice {
  const invoice = {
    ...(row as unknown as ProjectInvoice),
    amount: Number(row.amount) || 0,
    line_items: parseLineItems(row.line_items),
    time_allocations: parseAllocations(row.invoice_time_entry_allocations),
  } as ProjectInvoice;
  return {
    ...invoice,
    line_items: ensureLineItems(invoice),
  };
}

function hydrateProjectRow(row: UnknownRow): Project {
  const now = Date.now();
  const rates = Array.isArray(row.project_hourly_rates)
    ? row.project_hourly_rates as Array<{ hourly_rate: number | string; effective_at: string }>
    : [];
  const activeRate = rates
    .filter(rate => new Date(rate.effective_at).getTime() <= now)
    .sort((a, b) => b.effective_at.localeCompare(a.effective_at))[0];
  const memberIds = Array.isArray(row.project_members)
    ? row.project_members
        .map((membership: { member_id?: string }) => membership.member_id)
        .filter((id: unknown): id is string => typeof id === 'string')
    : [];

  return {
    ...(row as unknown as Project),
    hourly_rate: activeRate ? Number(activeRate.hourly_rate) : (row.hourly_rate == null ? null : Number(row.hourly_rate)),
    budget_value: row.budget_value == null ? null : Number(row.budget_value),
    tax_rate: row.tax_rate == null ? null : Number(row.tax_rate),
    member_ids: memberIds,
    project_members: undefined,
    project_hourly_rates: undefined,
  } as unknown as Project;
}

async function getInvoiceWithAllocations(
  projectId: string,
  invoiceId: string | undefined,
): Promise<ProjectInvoice | RenderError> {
  if (!invoiceId) return { error: 'invoiceId required for invoice email' };
  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from('project_invoices')
    .select('*, invoice_time_entry_allocations(*)')
    .eq('id', invoiceId)
    .eq('project_id', projectId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: 'Invoice not found' };
  return hydrateInvoiceRow(data as unknown as UnknownRow);
}

async function getProjectForInvoicePdf(projectId: string): Promise<Project | RenderError> {
  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from('projects')
    .select(`
      *,
      project_members ( member_id ),
      project_hourly_rates ( hourly_rate, effective_at )
    `)
    .eq('id', projectId)
    .is('deleted_at', null)
    .is('project_hourly_rates.deleted_at', null)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: 'Project not found' };
  return hydrateProjectRow(data as unknown as UnknownRow);
}

async function getPrimaryContactForInvoicePdf(projectId: string): Promise<Contact | undefined> {
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('project_contacts')
    .select('contact:contacts!inner(*)')
    .eq('project_id', projectId)
    .eq('is_primary_client', true)
    // A contact in Trash is no longer the one billed.
    .is('contact.deleted_at', null)
    .limit(1)
    .maybeSingle();
  const contact = data?.contact;
  return contact ? contact as unknown as Contact : undefined;
}

async function getBusinessSettingsForInvoicePdf(): Promise<BusinessSettings | null> {
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('business_settings')
    .select('*')
    .limit(1)
    .maybeSingle();
  return (data || null) as BusinessSettings | null;
}

async function getProjectInvoicesForPdf(projectId: string): Promise<ProjectInvoice[]> {
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('project_invoices')
    .select('*, invoice_time_entry_allocations(*)')
    .eq('project_id', projectId)
    .is('deleted_at', null)
    .order('date', { ascending: false });
  return (data || []).map(row => hydrateInvoiceRow(row as unknown as UnknownRow));
}

async function getProjectTimeEntriesForPdf(projectId: string): Promise<TimeEntry[]> {
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('project_time_entries')
    .select('*')
    .eq('project_id', projectId)
    .is('deleted_at', null)
    .order('start_time', { ascending: false });
  return (data || []) as TimeEntry[];
}

async function getTeamForInvoicePdf(): Promise<Pick<TeamMember, 'id' | 'name'>[]> {
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('team_members')
    .select('id, name')
    .order('created_at', { ascending: true });
  return (data || []) as Pick<TeamMember, 'id' | 'name'>[];
}

async function getSenderName(memberId: string | null | undefined): Promise<string> {
  if (!memberId) return '';
  const supabase = getServiceClient();
  const { data } = await supabase
    .from('team_members')
    .select('name')
    .eq('id', memberId)
    .maybeSingle();
  return typeof data?.name === 'string' ? data.name : '';
}

/** `INV-007.pdf` for the dark edition, `INV-007-light.pdf` for the one on white. */
function invoicePdfFilename(invoiceNumber: string, theme: InvoicePdfTheme = 'dark'): string {
  const safe = invoiceNumber
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${safe || 'invoice'}${theme === 'paper' ? '-light' : ''}.pdf`;
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer | Uint8Array | string>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function invoicePdfRenderError(error: unknown): RenderError {
  const message = error instanceof InvoicePdfIntegrityError
    ? error.message
    : process.env.NODE_ENV === 'production'
      ? 'Failed to render invoice PDF attachment'
      : `Failed to render invoice PDF attachment: ${error instanceof Error ? error.message : String(error)}`;
  console.error('Invoice PDF attachment render failed', error);
  return { error: message };
}

/** Everything the invoice PDF needs, loaded once per render. */
async function loadInvoicePdfData(
  projectId: string,
  invoiceId: string,
  triggeredBy: string | null,
  asSent: boolean,
): Promise<InvoicePdfData | RenderError> {
  const [
    project,
    invoice,
    primaryContact,
    businessSettings,
    timeEntries,
    projectInvoices,
    team,
    portal,
    senderName,
    brand,
    region,
  ] = await Promise.all([
    getProjectForInvoicePdf(projectId),
    getInvoiceWithAllocations(projectId, invoiceId),
    getPrimaryContactForInvoicePdf(projectId),
    getBusinessSettingsForInvoicePdf(),
    getProjectTimeEntriesForPdf(projectId),
    getProjectInvoicesForPdf(projectId),
    getTeamForInvoicePdf(),
    getPortalInfo(projectId),
    getSenderName(triggeredBy),
    getBrand(),
    getRegion(),
  ]);

  if ('error' in project) return project;
  if ('error' in invoice) return invoice;
  // Task links and titles for this invoice's per-task lines; never fails the email.
  const taskContext = await withInvoiceTaskContext(getServiceClient(), timeEntries, [invoice]);

  try {
    const portalInvoiceUrl = portal
      ? `${portalUrl(portal.token)}?invoice=${encodeURIComponent(invoice.invoice_number)}`
      : null;
    return buildInvoiceData({
      invoice: asSent ? asSentInvoice(invoice) : invoice,
      project,
      primaryContact,
      businessSettings,
      senderName,
      options: {
        ...DEFAULT_INVOICE_PDF_OPTIONS,
        ...(project.invoice_pdf_options ?? {}),
      },
      // The uploaded files' own URLs (.png or .jpg): react-pdf validates
      // images by URL extension, so the /api/logo route would be rejected.
      brand,
      region,
      portalUrl: portalInvoiceUrl,
      timeEntries: taskContext.entries,
      tasks: taskContext.tasks,
      projectInvoices,
      team,
    });
  } catch (error) {
    return invoicePdfRenderError(error);
  }
}

async function renderInvoicePdf(
  data: InvoicePdfData,
  theme: InvoicePdfTheme,
): Promise<EmailAttachment | RenderError> {
  try {
    const [{ renderToStream }, React, { InvoiceDocument }] = await Promise.all([
      import('@react-pdf/renderer'),
      import('react'),
      import('@/lib/invoice-pdf/InvoiceDocument'),
    ]);
    const document = React.createElement(InvoiceDocument, { data, theme }) as unknown as Parameters<typeof renderToStream>[0];
    const stream = await renderToStream(document);
    return {
      filename: invoicePdfFilename(data.invoiceNumber, theme),
      content: await streamToBuffer(stream),
      contentType: 'application/pdf',
    };
  } catch (error) {
    return invoicePdfRenderError(error);
  }
}

/** One edition of the invoice: the dark canvas by default, or paper for printing. */
export async function buildInvoicePdfAttachment(
  projectId: string,
  invoiceId: string,
  triggeredBy?: string | null,
  theme: InvoicePdfTheme = 'dark',
  /** The copy an email carries: a draft reads as the sent invoice it is about to be. */
  asSent = false,
): Promise<EmailAttachment | RenderError> {
  const data = await loadInvoicePdfData(projectId, invoiceId, triggeredBy ?? null, asSent);
  if ('error' in data) return data;
  return renderInvoicePdf(data, theme);
}

/**
 * The one attachment an invoice email carries: the dark edition, the same
 * canvas as the mail it rides in, the portal and the preview. Two files
 * that differ only in color read as a duplicate to whoever files them; the
 * paper edition stays a download from the app for the rare print case.
 */
export async function buildInvoiceEmailAttachments(
  projectId: string,
  invoiceId: string,
  triggeredBy?: string | null,
): Promise<EmailAttachment[] | RenderError> {
  const built = await buildInvoicePdfAttachment(projectId, invoiceId, triggeredBy, 'dark', true);
  return 'error' in built ? built : [built];
}

interface BudgetUsage {
  totalHours: number;
  totalAccrued: number;
  currentUsage: number;
}

/** Budget usage from approved client time and sent invoices, by the rule the Billing tab uses. */
async function getBudgetUsage(project: ProjectRow): Promise<BudgetUsage> {
  const [entries, invoices, { currency }] = await Promise.all([
    getClientTime(project.id),
    project.budget_type === 'amount' && !billsHourly(project) ? getSentInvoices(project.id) : [],
    getRegion(),
  ]);
  return budgetUsage(project, invoices, entries, currency);
}

function budgetUsage(project: ProjectRow, invoices: ProjectInvoice[], entries: TimeEntry[], currency: string): BudgetUsage {
  const work = entries.map((entry) => ({ id: entry.id, hours: getWorkedHours(entry), hourly_rate: entry.hourly_rate }));
  return {
    totalHours: work.reduce((sum, entry) => sum + entry.hours, 0),
    totalAccrued: billsHourly(project) ? totalBillableAmount(work, project.hourly_rate ?? 0) : 0,
    // A budget is in the workspace currency: invoices in another one never count toward it.
    currentUsage: project.budget_type ? projectBudgetUsed(project, invoices.filter(invoiceInCurrency(currency)), entries) : 0,
  };
}

/** The last money received: a part payment counts like a full one. */
function lastPayment(project: ProjectRow, invoices: ProjectInvoice[]): { date: string; amount: number; currency: string | null } | null {
  const payments = invoices.flatMap((invoice) => invoice.payments?.length
    ? invoice.payments.map((payment) => ({ date: payment.paid_date, amount: payment.amount, currency: invoice.currency ?? null }))
    : invoice.status === 'paid' && invoice.paid_date
      ? [{ date: invoice.paid_date, amount: invoiceTotal(invoice, invoiceTaxRate(invoice, project.tax_rate)), currency: invoice.currency ?? null }]
      : []);
  return payments.sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
}

// ─── Rendering ────────────────────────────────────────────────────────────────

export async function renderCommunication(
  projectId: string,
  type: ClientCommType,
  slotOverrides: Record<string, string> = {},
  context: RenderContext = {},
  recipientsOverride?: Partial<Recipients>,
): Promise<RenderedCommunication | RenderError> {
  const project = await getProject(projectId);
  if (!project) return { error: 'Project not found' };

  // Client email follows the modules, here at the one place every send,
  // preview and queued approval passes: everything but the invoice email
  // leads to the client portal, invoices and budget figures are Client
  // invoicing's, and every one goes to the project's client, a contact.
  // An unreadable switch throws (ModuleReadError).
  const modules = await enabledModuleSet(getServiceClient());
  if (type !== 'invoice' && !modules.has('portal')) return { error: moduleOffMessage('portal') };
  if ((type === 'invoice' || type === 'budget_threshold' || type === 'dollar_interval' || type === 'budget_extended')
    && !modules.has('billing')) {
    return { error: moduleOffMessage('billing') };
  }
  if (!modules.has('contacts')) return { error: moduleOffMessage('contacts') };

  const portal = await getPortalInfo(projectId);
  if (!portal && type !== 'invoice') {
    return { error: 'Portal is not enabled for this project' };
  }

  const invoiceClient = type === 'invoice' ? await getInvoiceClient(projectId) : null;
  if (invoiceClient && 'error' in invoiceClient) return invoiceClient;
  const client = invoiceClient ?? await getPrimaryClient(projectId);
  if (!client) return { error: 'No primary client contact with an email address', code: 'NO_CLIENT_EMAIL' };

  const recipients = resolveRecipients(client.email, recipientsOverride);
  if (recipients.to.length === 0) {
    return { error: 'At least one valid To recipient is required' };
  }

  // Strip empty / whitespace-only overrides so they fall through to defaults.
  // Required slots (subject, alert_paragraph, etc.) recover their non-empty
  // default copy; truly optional slots (welcome_message, closing_note,
  // custom_paragraph) have '' as their default and stay empty. This is the
  // single source of truth preventing blank-subject / blank-body emails
  // regardless of whether the value came from the approver modal or a
  // misbehaving API caller.
  const overrides: Record<string, string> = Object.fromEntries(
    Object.entries(slotOverrides).filter(([, v]) => typeof v === 'string' && v.trim().length > 0),
  );

  // Amounts and dates in the workspace's currency and locale; an invoice
  // email uses the invoice's own currency in place of the workspace's.
  const workspaceRegion = await getRegion();
  const region = { currency: workspaceRegion.currency, locale: workspaceRegion.locale };

  const common = {
    brand: await getBrand(),
    projectName: project.name,
    clientName: client.name,
    portalUrl: portal ? portalUrl(portal.token) : '',
    logoUrl: portal?.logoUrl || undefined,
  };

  if (type === 'portal_welcome') {
    if (!portal) return { error: 'Portal is not enabled for this project' };
    const defaults = portalWelcomeDefaults({
      projectName: project.name,
      portalWelcomeMessage: portal.welcomeMessage,
    });
    const slots: PortalWelcomeSlots = { ...defaults, ...(overrides as Partial<PortalWelcomeSlots>) };
    const { subject, html, text } = buildPortalWelcomeEmail({ ...common, slots });
    return {
      to: recipients.to,
      cc: recipients.cc,
      bcc: recipients.bcc,
      contactId: client.contactId,
      subject,
      html,
      text,
      defaults: defaults as unknown as Record<string, string>,
      metadata: {},
    };
  }

  if (type === 'project_summary') {
    const supabase = getServiceClient();
    // Balance, payments and budget are Client invoicing's. Switched off
    // the summary is the update and the portal link alone.
    if (!(await moduleEnabled(supabase, 'billing'))) {
      const defaults = projectSummaryDefaults({ projectName: project.name });
      const slots: ProjectSummarySlots = { ...defaults, ...(overrides as Partial<ProjectSummarySlots>) };
      const { subject, html, text } = buildProjectSummaryEmail({
        ...common,
        unpaid: 0,
        overdue: 0,
        notInvoicedHours: null,
        lastPaymentDate: null,
        lastPaymentAmount: null,
        budgetType: null,
        budgetValue: null,
        budgetUsed: null,
        billing: false,
        slots,
        region,
      });
      return {
        to: recipients.to,
        cc: recipients.cc,
        bcc: recipients.bcc,
        contactId: client.contactId,
        subject,
        html,
        text,
        defaults: defaults as unknown as Record<string, string>,
        metadata: {},
      };
    }
    const [invoices, entries] = await Promise.all([getSentInvoices(projectId), getClientTime(projectId)]);
    // The client's own figures, the ones the portal shows, in the workspace
    // currency: an invoice in another one is never added, and the email says so.
    const { balance, notInvoiced } = portalBilling({
      project, invoices, entries, currency: region.currency, showInvoices: true, showHours: modules.has('time'),
    });
    const budgetUsed = project.budget_type && project.budget_value
      ? budgetUsage(project, invoices, entries, region.currency).currentUsage
      : null;
    const lastPaid = lastPayment(project, invoices);

    const defaults = projectSummaryDefaults({ projectName: project.name });
    const slots: ProjectSummarySlots = { ...defaults, ...(overrides as Partial<ProjectSummarySlots>) };
    const { subject, html, text } = buildProjectSummaryEmail({
      ...common,
      unpaid: balance?.unpaid ?? 0,
      overdue: balance?.overdue ?? 0,
      notInvoicedHours: notInvoiced?.hours ?? null,
      lastPaymentDate: lastPaid?.date ?? null,
      lastPaymentAmount: lastPaid?.amount ?? null,
      lastPaymentCurrency: lastPaid?.currency ?? null,
      budgetType: project.budget_type,
      budgetValue: project.budget_value,
      budgetUsed,
      slots,
      region,
      balanceNote: excludedNote(balance?.excluded ?? 0),
    });

    return {
      to: recipients.to,
      cc: recipients.cc,
      bcc: recipients.bcc,
      contactId: client.contactId,
      subject,
      html,
      text,
      defaults: defaults as unknown as Record<string, string>,
      metadata: {},
    };
  }

  if (type === 'invoice') {
    const loaded = await getInvoiceWithAllocations(projectId, context.invoiceId);
    if ('error' in loaded) return loaded;
    const invoice = asSentInvoice(loaded);
    const { data: payments, error: paymentsError } = await getServiceClient()
      .from('invoice_payments')
      .select('amount')
      .eq('invoice_id', invoice.id)
      .is('deleted_at', null);
    if (paymentsError) return { error: paymentsError.message };
    // What the PDF and the app show: tax included, and what is left once part of it is paid.
    const taxRate = invoiceTaxRate(invoice, invoiceClient?.taxRate);
    const total = invoiceTotal(invoice, taxRate);
    const paidSoFar = invoicePaidTotal({ payments: (payments ?? []) as ProjectInvoice['payments'] });
    const partPaid = (invoice.status === 'sent' || invoice.status === 'overdue') && paidSoFar > 0 && paidSoFar < total;
    const amounts = { amount: partPaid ? Math.round((total - paidSoFar) * 100) / 100 : total, paidSoFar: partPaid ? paidSoFar : 0 };
    const invoicePortalUrl = portal
      ? `${portalUrl(portal.token)}?invoice=${encodeURIComponent(invoice.invoice_number)}`
      : null;
    // The invoice's own currency, so a later workspace change never relabels it.
    const invoiceCurrency = (invoice.currency || region.currency).toUpperCase();
    const defaults = invoiceEmailDefaults({
      projectName: project.name,
      invoiceNumber: invoice.invoice_number,
      ...amounts,
      dueDate: invoice.due_date,
      paidDate: invoice.paid_date,
      status: invoice.status,
      currency: invoiceCurrency,
      locale: region.locale,
    });
    const slots: InvoiceEmailSlots = { ...defaults, ...(overrides as Partial<InvoiceEmailSlots>) };
    const attachmentFilename = invoicePdfFilename(invoice.invoice_number);
    const { subject, html, text } = buildInvoiceEmail({
      ...common,
      portalUrl: invoicePortalUrl,
      invoiceNumber: invoice.invoice_number,
      invoiceAmount: amounts.amount,
      paidSoFar: amounts.paidSoFar,
      issueDate: invoice.date,
      dueDate: invoice.due_date,
      paidDate: invoice.paid_date,
      status: invoice.status,
      slots,
      currency: invoiceCurrency,
      locale: region.locale,
    });

    return {
      to: recipients.to,
      cc: recipients.cc,
      bcc: recipients.bcc,
      contactId: client.contactId,
      subject,
      html,
      text,
      defaults: defaults as unknown as Record<string, string>,
      metadata: {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoice_number,
        invoiceAmount: invoice.amount,
        invoiceCurrency,
        invoiceStatus: invoice.status,
        issueDate: invoice.date,
        dueDate: invoice.due_date,
        paidDate: invoice.paid_date,
        attachmentFilename,
      },
      // One attachment, the dark edition that matches the mail. The paper
      // edition is a download from the app, never a second file here.
      attachments: [
        {
          filename: attachmentFilename,
          contentType: 'application/pdf',
          previewUrl: `/api/projects/${projectId}/invoices/${invoice.id}/pdf?as=sent`,
        },
      ],
    };
  }

  if (type === 'budget_threshold') {
    if (!project.budget_type || !project.budget_value) {
      return { error: 'Project has no budget configured' };
    }
    const thresholdPct = context.thresholdPct;
    if (!thresholdPct || thresholdPct <= 0) {
      return { error: 'thresholdPct required for budget_threshold' };
    }
    const usage = await getBudgetUsage(project);
    const defaults = budgetThresholdDefaults({
      projectName: project.name,
      thresholdPct,
      budgetType: project.budget_type,
    });
    const slots: BudgetThresholdSlots = { ...defaults, ...(overrides as Partial<BudgetThresholdSlots>) };
    const { subject, html, text } = buildBudgetThresholdEmail({
      ...common,
      budgetType: project.budget_type,
      budgetValue: project.budget_value,
      currentUsage: usage.currentUsage,
      thresholdPct,
      slots,
      region,
    });
    return {
      to: recipients.to,
      cc: recipients.cc,
      bcc: recipients.bcc,
      contactId: client.contactId,
      subject,
      html,
      text,
      defaults: defaults as unknown as Record<string, string>,
      metadata: { threshold: thresholdPct },
    };
  }

  if (type === 'dollar_interval') {
    if (!billsHourly(project) || !project.hourly_rate) {
      return { error: 'Dollar interval alerts require an hourly project' };
    }
    const milestone = context.milestone;
    if (!milestone || milestone <= 0) {
      return { error: 'milestone required for dollar_interval' };
    }
    const usage = await getBudgetUsage(project);
    const defaults = dollarIntervalDefaults({ projectName: project.name, milestone, region });
    const slots: DollarIntervalSlots = { ...defaults, ...(overrides as Partial<DollarIntervalSlots>) };
    const { subject, html, text } = buildDollarIntervalEmail({
      ...common,
      milestone,
      totalAccrued: usage.totalAccrued,
      hourlyRate: project.hourly_rate,
      totalHours: usage.totalHours,
      slots,
      region,
    });
    return {
      to: recipients.to,
      cc: recipients.cc,
      bcc: recipients.bcc,
      contactId: client.contactId,
      subject,
      html,
      text,
      defaults: defaults as unknown as Record<string, string>,
      metadata: { type: 'dollar_interval', milestone },
    };
  }

  if (type === 'budget_extended') {
    if (!project.budget_type) return { error: 'Project has no budget configured' };
    const { oldBudget, newBudget } = context;
    if (oldBudget === undefined || newBudget === undefined) {
      return { error: 'oldBudget and newBudget required for budget_extended' };
    }
    // Fallback to the current (new) project type for either side if the caller
    // didn't supply it. This preserves correct rendering for legacy pending rows
    // that were enqueued before type-aware metadata existed.
    const oldBudgetType = context.oldBudgetType ?? project.budget_type;
    const newBudgetType = context.newBudgetType ?? project.budget_type;
    const usage = await getBudgetUsage(project);
    const defaults = budgetExtendedDefaults({
      projectName: project.name,
      oldBudget,
      oldBudgetType,
      newBudget,
      newBudgetType,
      region,
    });
    const slots: BudgetExtendedSlots = { ...defaults, ...(overrides as Partial<BudgetExtendedSlots>) };
    const { subject, html, text } = buildBudgetExtendedEmail({
      ...common,
      oldBudget,
      oldBudgetType,
      newBudget,
      newBudgetType,
      currentUsage: usage.currentUsage,
      slots,
      region,
    });
    return {
      to: recipients.to,
      cc: recipients.cc,
      bcc: recipients.bcc,
      contactId: client.contactId,
      subject,
      html,
      text,
      defaults: defaults as unknown as Record<string, string>,
      metadata: { oldBudget, newBudget, oldBudgetType, newBudgetType },
    };
  }

  return { error: `Unknown communication type: ${type}` };
}

// ─── Persistence helpers ──────────────────────────────────────────────────────

interface InsertRowArgs {
  projectId: string;
  contactId: string;
  type: ClientCommType;
  status: 'sent' | 'pending' | 'failed';
  subject: string;
  renderedHtml: string;
  renderedText: string;
  slotOverrides: Record<string, string>;
  metadata: Record<string, any>;
  recipients: Recipients;
  triggeredBy?: string | null;
}

type InsertOutcome =
  | { outcome: 'inserted'; id: string }
  | { outcome: 'duplicate' }
  | { outcome: 'error'; error: string };

/**
 * Inserts a new communication row.
 *
 * Returns 'duplicate' when a partial unique index (see migration
 * 20260415_client_comm_dedup.sql) blocks the insert because another
 * concurrent eval already wrote a dedup row for the same automated
 * threshold/milestone tuple. Callers MUST treat this as "another
 * process is handling it" and abort sending.
 */
async function insertCommunication(args: InsertRowArgs): Promise<InsertOutcome> {
  const supabase = getActorClient(args.triggeredBy, currentActorVia());
  const { data, error } = await supabase
    .from('client_communications')
    .insert({
      project_id: args.projectId,
      contact_id: args.contactId,
      notification_type: args.type,
      status: args.status,
      subject: args.subject,
      rendered_html: args.renderedHtml,
      rendered_text: args.renderedText,
      slot_overrides: args.slotOverrides,
      metadata: args.metadata,
      recipients: args.recipients,
      triggered_by: args.triggeredBy ?? null,
      sent_at: args.status === 'sent' ? new Date().toISOString() : null,
    })
    .select('id')
    .single();
  if (error) {
    // Postgres unique_violation: another process won the dedup race.
    if ((error as any).code === '23505') return { outcome: 'duplicate' };
    return { outcome: 'error', error: error.message };
  }
  if (!data) return { outcome: 'error', error: 'Insert returned no row' };
  return { outcome: 'inserted', id: data.id };
}

/**
 * Marks a previously inserted row as failed and stamps the error.
 * Also clears sent_at so reporting doesn't claim a successful send
 * for a row whose SMTP attempt actually failed. The unique-index
 * WHERE clause excludes status='failed' so this releases the dedup
 * lock and a future eval can retry.
 */
async function markCommunicationFailed(commId: string, errorMsg: string): Promise<void> {
  const supabase = getServiceClient();
  // Read existing metadata so we don't clobber it when stamping the error.
  const { data: row } = await supabase
    .from('client_communications')
    .select('metadata')
    .eq('id', commId)
    .maybeSingle();
  const prevMeta = (row?.metadata as Record<string, any> | null) || {};
  await supabase
    .from('client_communications')
    .update({
      status: 'failed',
      sent_at: null,
      metadata: { ...prevMeta, send_error: errorMsg },
    })
    .eq('id', commId);
}

async function notifyApprovers(
  project: ProjectRow,
  commId: string,
  type: ClientCommType,
  subject: string,
) {
  const recipients = await getApprovalRecipients(project);
  if (recipients.length === 0) return;
  const supabase = getServiceClient();
  const labels: Record<ClientCommType, string> = {
    portal_welcome: 'Portal welcome',
    project_summary: 'Project summary',
    invoice: 'Invoice email',
    budget_threshold: 'Budget threshold alert',
    dollar_interval: 'Dollar interval alert',
    budget_extended: 'Budget update',
  };
  const title = `${labels[type]} ready for review`;
  const link = `/projects/${project.id}?tab=communication&pending=${commId}`;
  for (const userId of recipients) {
    supabase
      .rpc('upsert_notification', {
        p_user_id: userId,
        p_title: title,
        p_message: `${project.name}: ${subject}`,
        p_link: link,
        p_entity_type: 'project',
        p_entity_id: project.id,
      })
      .then(
        () => {},
        (err) => {
          console.error('[client-notifications] notifyApprovers failed', {
            projectId: project.id,
            commId,
            userId,
            error: err?.message || err,
          });
        },
      );
  }
}

// ─── Public primitives ────────────────────────────────────────────────────────

/** Returns the rendered email without sending it. */
export async function previewCommunication(
  projectId: string,
  type: ClientCommType,
  slotOverrides: Record<string, string> = {},
  context: RenderContext = {},
  recipients?: Partial<Recipients>,
): Promise<RenderedCommunication | RenderError> {
  return renderCommunication(projectId, type, slotOverrides, context, recipients);
}

/**
 * Renders and sends, logging as `sent`.
 *
 * Order of operations is "insert dedup row first, then send" rather than
 * "send first, then log." That ordering matters for automated comm types
 * (budget_threshold, dollar_interval) because the partial unique indexes
 * on the dedup row act as the only protection against two concurrent eval
 * runs each shipping the same email. If we sent first, both racers would
 * pass the SMTP step before either one tried to record the row. Inserting
 * first turns the unique index into the lock.
 *
 * Failure handling: if the insert succeeds but SMTP fails, the row is
 * flipped to status='failed' which releases the unique-index lock so
 * the next eval can retry. If the insert collides with an existing
 * dedup row (Postgres 23505), we treat the call as a no-op success.
 */
export async function sendCommunication(
  projectId: string,
  type: ClientCommType,
  opts: {
    slotOverrides?: Record<string, string>;
    triggeredBy?: string | null;
    context?: RenderContext;
    extraMetadata?: Record<string, any>;
    recipients?: Partial<Recipients>;
  } = {},
): Promise<SendResult> {
  const rendered = await renderCommunication(
    projectId,
    type,
    opts.slotOverrides || {},
    opts.context || {},
    opts.recipients,
  );
  if ('error' in rendered) return { success: false, error: rendered.error, code: rendered.code };
  if (!rendered.subject.trim() || !rendered.html.trim()) {
    return { success: false, error: 'Rendered email is missing required content' };
  }

  const inserted = await insertCommunication({
    projectId,
    contactId: rendered.contactId,
    type,
    // Optimistic 'sent'. The race window between insert and SMTP
    // confirmation is short, and on send failure we flip to 'failed'
    // below. The alternative (insert as 'pending' first) would cause
    // automated rows to briefly appear in the human approval queue.
    status: 'sent',
    subject: rendered.subject,
    renderedHtml: rendered.html,
    renderedText: rendered.text,
    slotOverrides: opts.slotOverrides || {},
    metadata: { ...rendered.metadata, ...(opts.extraMetadata || {}) },
    recipients: { to: rendered.to, cc: rendered.cc, bcc: rendered.bcc },
    triggeredBy: opts.triggeredBy ?? null,
  });

  if (inserted.outcome === 'duplicate') {
    // Another process already raced to send this exact dedup tuple.
    // Returning success without sending is the correct no-op.
    return { success: true };
  }
  if (inserted.outcome === 'error') {
    return { success: false, error: inserted.error };
  }

  const commId = inserted.id;
  const invoiceId = typeof rendered.metadata.invoiceId === 'string'
    ? rendered.metadata.invoiceId
    : undefined;
  let attachments: EmailAttachment[] | undefined;
  if (type === 'invoice') {
    if (!invoiceId) {
      await markCommunicationFailed(commId, 'Invoice metadata is missing invoiceId');
      return { success: false, error: 'Invoice metadata is missing invoiceId' };
    }
    const built = await buildInvoiceEmailAttachments(projectId, invoiceId, opts.triggeredBy ?? null);
    if ('error' in built) {
      await markCommunicationFailed(commId, built.error);
      return { success: false, error: built.error };
    }
    attachments = built;
  }

  const sendRes = await sendTransactional({
    to: rendered.to,
    cc: rendered.cc.length ? rendered.cc : undefined,
    bcc: rendered.bcc.length ? rendered.bcc : undefined,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    attachments,
  });

  if (!sendRes.success) {
    await markCommunicationFailed(commId, sendRes.error || 'Send failed');
    return { success: false, error: sendRes.error || 'Send failed' };
  }

  if (type === 'invoice' && invoiceId) {
    return { success: true, communicationId: commId, markedSent: await markInvoiceSent(invoiceId, opts.triggeredBy ?? null) };
  }
  return { success: true, communicationId: commId };
}

/** Renders and stores a pending row awaiting team approval. */
export async function enqueuePendingCommunication(
  projectId: string,
  type: ClientCommType,
  opts: {
    slotOverrides?: Record<string, string>;
    context?: RenderContext;
    extraMetadata?: Record<string, any>;
    recipients?: Partial<Recipients>;
  } = {},
): Promise<SendResult> {
  const rendered = await renderCommunication(
    projectId,
    type,
    opts.slotOverrides || {},
    opts.context || {},
    opts.recipients,
  );
  if ('error' in rendered) return { success: false, error: rendered.error };
  if (!rendered.subject.trim() || !rendered.html.trim()) {
    return { success: false, error: 'Rendered email is missing required content' };
  }

  const project = await getProject(projectId);
  if (!project) return { success: false, error: 'Project not found' };

  const inserted = await insertCommunication({
    projectId,
    contactId: rendered.contactId,
    type,
    status: 'pending',
    subject: rendered.subject,
    renderedHtml: rendered.html,
    renderedText: rendered.text,
    slotOverrides: opts.slotOverrides || {},
    metadata: { ...rendered.metadata, ...(opts.extraMetadata || {}) },
    recipients: { to: rendered.to, cc: rendered.cc, bcc: rendered.bcc },
    triggeredBy: null,
  });

  if (inserted.outcome === 'duplicate') {
    // Another concurrent eval already enqueued this same dedup tuple.
    // Skip notifying approvers a second time.
    return { success: true };
  }
  if (inserted.outcome === 'error') {
    return { success: false, error: inserted.error };
  }

  await notifyApprovers(project, inserted.id, type, rendered.subject);
  return { success: true, communicationId: inserted.id };
}

/** Approves a pending communication: sends it and marks the row as sent. */
export async function approveCommunication(
  commId: string,
  triggeredBy: string | null,
  slotOverrides?: Record<string, string>,
  recipientsOverride?: Partial<Recipients>,
): Promise<SendResult> {
  const supabase = getActorClient(triggeredBy, currentActorVia());
  const { data: row } = await supabase
    .from('client_communications')
    .select('id, project_id, contact_id, notification_type, status, subject, rendered_html, rendered_text, slot_overrides, metadata, recipients, contact:contacts(email, deleted_at)')
    .eq('id', commId)
    .maybeSingle();
  if (!row) return { success: false, error: 'Communication not found' };
  if (row.status !== 'pending') return { success: false, error: 'Communication is not pending' };
  // Nothing goes out for a project in Trash, or to a contact in Trash.
  if (!(await projectIsLive(supabase, row.project_id))) return { success: false, error: 'Project not found' };

  const contact = row.contact as any;
  if (contact?.deleted_at) return { success: false, error: 'The client contact is in Trash' };
  if (!contact?.email) return { success: false, error: 'Contact has no email address' };

  let subject = row.subject || '';
  let html = row.rendered_html || '';
  // Preserve the plain-text alternative across approval. Falls back to the
  // stored render so SMTP still gets a multipart body even when the
  // approver doesn't edit any slots. Empty string means "no text", which
  // is OK only for legacy rows enqueued before rendered_text existed.
  let text = (row.rendered_text as string | null) || '';
  let finalOverrides = (row.slot_overrides as Record<string, string>) || {};
  let finalMetadata = (row.metadata as Record<string, any>) || {};

  // Resolve final recipients: start from what was stored at enqueue time,
  // falling back to the contact's email, then merge the approval-time override.
  const storedRecipients = (row.recipients as Partial<Recipients> | null) || {};
  const baseRecipients: Partial<Recipients> = {
    to: storedRecipients.to?.length ? storedRecipients.to : [contact.email],
    cc: storedRecipients.cc || [],
    bcc: storedRecipients.bcc || [],
  };
  const finalRecipients = resolveRecipients(
    contact.email,
    recipientsOverride ?? baseRecipients,
  );
  if (finalRecipients.to.length === 0) {
    return { success: false, error: 'At least one valid To recipient is required' };
  }

  // If overrides were edited at approval time, re-render with current data.
  if (slotOverrides) {
    finalOverrides = { ...finalOverrides, ...slotOverrides };
    const ctx: RenderContext = {
      thresholdPct: finalMetadata.threshold,
      milestone: finalMetadata.milestone,
      oldBudget: finalMetadata.oldBudget,
      newBudget: finalMetadata.newBudget,
      oldBudgetType: finalMetadata.oldBudgetType,
      newBudgetType: finalMetadata.newBudgetType,
      invoiceId: typeof finalMetadata.invoiceId === 'string' ? finalMetadata.invoiceId : undefined,
    };
    const rendered = await renderCommunication(
      row.project_id,
      row.notification_type as ClientCommType,
      finalOverrides,
      ctx,
      finalRecipients,
    );
    if ('error' in rendered) return { success: false, error: rendered.error };
    subject = rendered.subject;
    html = rendered.html;
    text = rendered.text;
    finalMetadata = { ...finalMetadata, ...rendered.metadata };
  }

  // Final guard: refuse to send if the stored row lost its rendered body
  // or the re-render above produced empty output. Protects against legacy
  // rows, template bugs, or callers passing every slot as whitespace.
  if (!subject.trim() || !html.trim()) {
    return { success: false, error: 'Email is missing a subject or body' };
  }

  // Claim the row BEFORE sending (CAS on status='pending') so a concurrent
  // approval or dismiss can't race this one into a double-send. The loser of
  // the race matches 0 rows and bails without emailing the client.
  const { data: claimed, error: claimError } = await supabase
    .from('client_communications')
    .update({
      status: 'sent',
      subject,
      rendered_html: html,
      rendered_text: text,
      slot_overrides: finalOverrides,
      metadata: finalMetadata,
      recipients: finalRecipients,
      triggered_by: triggeredBy,
      sent_at: new Date().toISOString(),
    })
    .eq('id', commId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();

  // A DB error is retryable; only report "not pending" when the CAS genuinely
  // matched zero rows (someone else approved or dismissed first).
  if (claimError) return { success: false, error: claimError.message };
  if (!claimed) return { success: false, error: 'Communication is not pending' };

  const invoiceId = row.notification_type === 'invoice' && typeof finalMetadata.invoiceId === 'string'
    ? finalMetadata.invoiceId
    : undefined;
  let attachments: EmailAttachment[] | undefined;
  if (row.notification_type === 'invoice') {
    if (!invoiceId) {
      await supabase
        .from('client_communications')
        .update({
          status: 'pending',
          sent_at: null,
          triggered_by: null,
          metadata: { ...finalMetadata, send_error: 'Invoice metadata is missing invoiceId' },
        })
        .eq('id', commId)
        .eq('status', 'sent');
      return { success: false, error: 'Invoice metadata is missing invoiceId' };
    }
    const built = await buildInvoiceEmailAttachments(row.project_id, invoiceId, triggeredBy);
    if ('error' in built) {
      await supabase
        .from('client_communications')
        .update({
          status: 'pending',
          sent_at: null,
          triggered_by: null,
          metadata: { ...finalMetadata, send_error: built.error },
        })
        .eq('id', commId)
        .eq('status', 'sent');
      return { success: false, error: built.error };
    }
    attachments = built;
  }

  const sendRes = await sendTransactional({
    to: finalRecipients.to,
    cc: finalRecipients.cc.length ? finalRecipients.cc : undefined,
    bcc: finalRecipients.bcc.length ? finalRecipients.bcc : undefined,
    subject,
    html,
    text: text || undefined,
    attachments,
  });
  if (!sendRes.success) {
    // Release the claim so the approval can be retried
    await supabase
      .from('client_communications')
      .update({ status: 'pending', sent_at: null, triggered_by: null })
      .eq('id', commId)
      .eq('status', 'sent');
    return { success: false, error: sendRes.error || 'Send failed' };
  }

  if (invoiceId) {
    return { success: true, communicationId: commId, markedSent: await markInvoiceSent(invoiceId, triggeredBy) };
  }
  return { success: true, communicationId: commId };
}

/** Marks a pending communication as dismissed without sending. */
export async function dismissCommunication(
  commId: string,
  triggeredBy: string | null,
): Promise<SendResult> {
  const supabase = getActorClient(triggeredBy, currentActorVia());
  const { error } = await supabase
    .from('client_communications')
    .update({
      status: 'dismissed',
      triggered_by: triggeredBy,
      dismissed_at: new Date().toISOString(),
    })
    .eq('id', commId)
    .eq('status', 'pending');
  if (error) return { success: false, error: error.message };
  return { success: true, communicationId: commId };
}

/**
 * Inserts a dismissed dedup row for a threshold or milestone that was
 * crossed at the same time as a higher one. Used to collapse a multi-
 * crossing eval into a single email (the highest), while still
 * recording the lower crossings so they never fire later.
 *
 * A unique-violation (23505) means a previous run already recorded this
 * crossing; that is the desired idempotent outcome. Any other error
 * (auth, constraint, schema drift) is logged so it's not silently masked.
 */
async function insertSupersededDismissal(args: {
  projectId: string;
  contactId: string;
  type: 'budget_threshold' | 'dollar_interval';
  metadata: Record<string, any>;
}): Promise<void> {
  const supabase = getServiceClient();
  const { error } = await supabase.from('client_communications').insert({
    project_id: args.projectId,
    contact_id: args.contactId,
    notification_type: args.type,
    status: 'dismissed',
    slot_overrides: {},
    metadata: { auto_dismissed: true, reason: 'superseded_by_higher', ...args.metadata },
    recipients: { to: [], cc: [], bcc: [] },
    triggered_by: null,
    dismissed_at: new Date().toISOString(),
  });
  if (error && (error as any).code !== '23505') {
    console.error('[client-notifications] insertSupersededDismissal failed', {
      projectId: args.projectId,
      type: args.type,
      metadata: args.metadata,
      error: error.message,
    });
  }
}

/**
 * Automation dispatch: either sends directly or enqueues for approval
 * based on the project's `require_alert_approval` setting.
 */
async function dispatchAutomated(
  projectId: string,
  type: ClientCommType,
  context: RenderContext,
  extraMetadata: Record<string, any> = {},
): Promise<SendResult> {
  const portal = await getPortalInfo(projectId);
  if (!portal) return { success: false, error: 'Portal disabled' };
  if (portal.requireApproval) {
    return enqueuePendingCommunication(projectId, type, { context, extraMetadata });
  }
  return sendCommunication(projectId, type, { context, extraMetadata });
}

// ─── Automation evaluators ────────────────────────────────────────────────────

/**
 * Called after time-entry mutations. Routes to the configured alert_mode.
 * Fire-and-forget safe: swallows its own errors.
 */
export async function evaluateBudgetAlerts(projectId: string): Promise<void> {
  try {
    const project = await getProject(projectId);
    if (!project) return;
    const portal = await getPortalInfo(projectId);
    if (!portal || portal.alertMode === 'none') return;

    if (portal.alertMode === 'percentage') {
      await evaluatePercentageAlerts(project, portal);
    } else if (portal.alertMode === 'dollar_interval') {
      await evaluateDollarIntervalAlerts(project, portal);
    }
  } catch {
    // Never let automation failures surface to the caller.
  }
}

async function evaluatePercentageAlerts(project: ProjectRow, portal: PortalInfo): Promise<void> {
  if (!project.budget_type || !project.budget_value || project.budget_value <= 0) return;

  const usage = await getBudgetUsage(project);
  const currentPct = (usage.currentUsage / project.budget_value) * 100;
  const thresholds = [...portal.notificationThresholds].sort((a, b) => a - b);

  // When rearm mode is on, a threshold only counts as "handled" if it was
  // fired under the current budget era (latest project_budget_history row).
  // When off, any past firing blocks re-sending (absolute behavior).
  const currentEraId = portal.rearmThresholdsOnBudgetChange
    ? await getLatestBudgetHistoryId(project.id)
    : null;

  const supabase = getServiceClient();
  const { data: existing } = await supabase
    .from('client_communications')
    .select('metadata, status')
    .eq('project_id', project.id)
    .eq('notification_type', 'budget_threshold')
    .in('status', ['pending', 'sent', 'dismissed']);

  const handled = new Set<number>();
  for (const row of existing || []) {
    const meta = (row.metadata as any) || {};
    const t = meta.threshold;
    if (typeof t !== 'number') continue;
    if (portal.rearmThresholdsOnBudgetChange) {
      // Rearm mode: only rows fired under the CURRENT era count as handled.
      if (meta.fired_under_history_id === currentEraId) handled.add(t);
    } else {
      // Absolute mode: a row blocks re-firing only if it was fired under the
      // same budget type. Type switches (e.g. amount -> hours) treat the new
      // budget as distinct, so 75% under the new unit can fire again. Legacy
      // rows (no fired_under_budget_type) stay conservative and always block.
      const firedType = meta.fired_under_budget_type;
      if (!firedType || firedType === project.budget_type) handled.add(t);
    }
  }

  const fireMeta: Record<string, any> = {};
  if (currentEraId) fireMeta.fired_under_history_id = currentEraId;
  if (project.budget_type) fireMeta.fired_under_budget_type = project.budget_type;

  // Collapse storms: if a single eval crosses multiple thresholds (e.g. a
  // large timer bump goes from 40% straight to 95%, crossing 50/75/90), we
  // send one email for the highest and auto-dismiss the lower crossings so
  // they don't fire on the next eval. thresholds is ascending.
  const crossed = thresholds.filter(t => currentPct >= t && !handled.has(t));
  if (crossed.length === 0) return;
  const highest = crossed[crossed.length - 1];
  const skipped = crossed.slice(0, -1);

  if (skipped.length > 0) {
    const primary = await getPrimaryClient(project.id);
    if (primary) {
      for (const t of skipped) {
        await insertSupersededDismissal({
          projectId: project.id,
          contactId: primary.contactId,
          type: 'budget_threshold',
          metadata: { threshold: t, superseded_by: highest, ...fireMeta },
        });
      }
    }
  }

  await dispatchAutomated(
    project.id,
    'budget_threshold',
    { thresholdPct: highest },
    fireMeta,
  );
}

async function evaluateDollarIntervalAlerts(project: ProjectRow, portal: PortalInfo): Promise<void> {
  if (!billsHourly(project) || !project.hourly_rate || project.hourly_rate <= 0) return;
  const interval = portal.dollarInterval;
  if (!interval || interval <= 0) return;

  const usage = await getBudgetUsage(project);
  if (usage.totalAccrued <= 0) return;

  const latestMilestone = Math.floor(usage.totalAccrued / interval) * interval;
  if (latestMilestone <= 0) return;

  const supabase = getServiceClient();
  const { data: existing } = await supabase
    .from('client_communications')
    .select('metadata')
    .eq('project_id', project.id)
    .eq('notification_type', 'dollar_interval')
    .in('status', ['pending', 'sent', 'dismissed']);

  const sent = new Set<number>();
  for (const row of existing || []) {
    const m = (row.metadata as any)?.milestone;
    if (typeof m === 'number') sent.add(m);
  }

  // Collapse storms: if tracked accrual jumped past several milestones in a
  // single eval, fire once for the highest crossed milestone and silently
  // dismiss the intermediate ones so they never trigger later.
  const crossed: number[] = [];
  for (let m = interval; m <= latestMilestone; m += interval) {
    if (!sent.has(m)) crossed.push(m);
  }
  if (crossed.length === 0) return;
  const highest = crossed[crossed.length - 1];
  const skipped = crossed.slice(0, -1);

  if (skipped.length > 0) {
    const primary = await getPrimaryClient(project.id);
    if (primary) {
      for (const m of skipped) {
        await insertSupersededDismissal({
          projectId: project.id,
          contactId: primary.contactId,
          type: 'dollar_interval',
          metadata: { milestone: m, superseded_by: highest },
        });
      }
    }
  }

  await dispatchAutomated(project.id, 'dollar_interval', { milestone: highest }, { milestone: highest });
}

/**
 * Called when a project's budget_value or budget_type changes.
 *
 * Behavior:
 * - If both sides represent a real budget (type + positive value), sends the
 *   "Budget updated" email with BOTH units rendered in their own unit.
 * - Handles type-only changes (e.g. $5,000 -> 5,000 hrs) as meaningful changes.
 * - In absolute mode, silently marks already-crossed thresholds at the new
 *   budget as dismissed so they don't re-fire. Dismissal rows are stamped
 *   with the current budget type so a later type switch can allow re-firing.
 * - In rearm mode, skips auto-dismiss so thresholds fire fresh in the new era.
 */
export async function handleBudgetChange(
  projectId: string,
  oldBudgetType: BudgetType,
  oldBudgetValue: number | null,
  newBudgetType: BudgetType,
  newBudgetValue: number | null,
  triggeredBy: string | null = null,
  newHistoryId: string | null = null,
): Promise<void> {
  try {
    // True no-op: nothing changed on either field.
    if (oldBudgetType === newBudgetType && oldBudgetValue === newBudgetValue) return;

    const project = await getProject(projectId);
    if (!project) return;
    const portal = await getPortalInfo(projectId);
    if (!portal) return;

    // Only send the "budget updated" email when BOTH sides are a real budget.
    // Initial set (null -> X), clears (X -> null), and zero/negative budgets
    // don't fit the "from X to Y" framing.
    const oldIsReal = oldBudgetType != null && oldBudgetValue != null && oldBudgetValue > 0;
    const newIsReal = newBudgetType != null && newBudgetValue != null && newBudgetValue > 0;
    if (oldIsReal && newIsReal) {
      await dispatchAutomated(
        projectId,
        'budget_extended',
        {
          oldBudget: oldBudgetValue,
          newBudget: newBudgetValue,
          oldBudgetType: oldBudgetType as 'hours' | 'amount',
          newBudgetType: newBudgetType as 'hours' | 'amount',
        },
        {
          oldBudget: oldBudgetValue,
          newBudget: newBudgetValue,
          oldBudgetType,
          newBudgetType,
        },
      );
    }

    // Rearm mode: every budget change starts a new era. Thresholds already
    // crossed under the new budget SHOULD fire fresh, so skip auto-dismiss
    // entirely and let evaluatePercentageAlerts handle them under the new era.
    if (portal.rearmThresholdsOnBudgetChange) return;

    // Absolute mode: pre-mark already-crossed thresholds at the new budget as
    // dismissed, so evaluateBudgetAlerts won't fire duplicates. Skip when the
    // new state has no usable budget (type missing or value <= 0).
    if (
      portal.alertMode === 'percentage' &&
      newBudgetType &&
      newBudgetValue != null &&
      newBudgetValue > 0
    ) {
      const usage = await getBudgetUsage({
        ...project,
        budget_type: newBudgetType,
        budget_value: newBudgetValue,
      });
      const currentPct = (usage.currentUsage / newBudgetValue) * 100;

      const supabase = getServiceClient();
      const { data: existing } = await supabase
        .from('client_communications')
        .select('metadata')
        .eq('project_id', projectId)
        .eq('notification_type', 'budget_threshold')
        // Match the eval query's status filter. Excluding 'failed' here
        // means a prior failed send won't be auto-dismissed away; the
        // next eval is still free to retry it.
        .in('status', ['pending', 'sent', 'dismissed']);
      // Only count rows under the SAME budget type as "already handled" for
      // this type's dedup. A type switch lets thresholds under the new unit
      // re-fire. Legacy rows without fired_under_budget_type stay conservative
      // and always block.
      const handled = new Set<number>();
      for (const row of existing || []) {
        const meta = (row.metadata as any) || {};
        const t = meta.threshold;
        if (typeof t !== 'number') continue;
        const firedType = meta.fired_under_budget_type;
        if (!firedType || firedType === newBudgetType) handled.add(t);
      }

      const primary = await getPrimaryClient(projectId);
      if (!primary) return;

      for (const threshold of portal.notificationThresholds) {
        if (currentPct >= threshold && !handled.has(threshold)) {
          await supabase.from('client_communications').insert({
            project_id: projectId,
            contact_id: primary.contactId,
            notification_type: 'budget_threshold',
            status: 'dismissed',
            subject: null,
            rendered_html: null,
            slot_overrides: {},
            metadata: {
              threshold,
              auto_dismissed: true,
              reason: 'budget_change',
              fired_under_budget_type: newBudgetType,
              ...(newHistoryId ? { fired_under_history_id: newHistoryId } : {}),
            },
            triggered_by: triggeredBy,
            dismissed_at: new Date().toISOString(),
          });
        }
      }
    }
  } catch {
    // Never let automation failures surface to the caller.
  }
}

// ─── Legacy exports (kept for existing time-entry route imports) ──────────────

/**
 * @deprecated Use `evaluateBudgetAlerts` directly. Kept so existing
 * time-entry route imports keep working during the migration.
 */
export const checkBudgetThresholds = evaluateBudgetAlerts;

/** @deprecated Use `sendCommunication(projectId, 'portal_welcome', ...)`. */
export async function sendPortalWelcome(projectId: string): Promise<SendResult> {
  return sendCommunication(projectId, 'portal_welcome');
}

/** @deprecated Use `sendCommunication(projectId, 'project_summary', ...)`. */
export async function sendProjectSummary(projectId: string): Promise<SendResult> {
  return sendCommunication(projectId, 'project_summary');
}
