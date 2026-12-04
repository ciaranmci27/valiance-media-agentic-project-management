import { createClient } from '@supabase/supabase-js';
import { withInvoiceTaskContext } from '@/lib/api/invoice-task-lines';
import { NextRequest, NextResponse } from 'next/server';
import type { PortalData, PortalSectionKey, ProjectInvoice, InvoicePayment, TimeEntry, BusinessSettings, Contact, Project } from '@/lib/types';
import type { InvoicePdfData, InvoicePdfOptions } from '@/lib/invoice-pdf/types';
import { DEFAULT_SECTION_ORDER } from '@/lib/types';
import {
  demoPortalSettings, demoPortalUpdates, demoPortalUpdateAttachments,
  demoProjects, demoEntityFiles,
  demoTimeEntries,
  demoTeam, demoProjectInvoices,
} from '@/lib/demo-data';
import type { Brand } from '@/lib/brand';
import { getBrand } from '@/lib/brand/server';
import { getRegion } from '@/lib/region/server';
import type { Region } from '@/lib/region';
import { getWorkedHours, getWorkedMs, isClientBillable } from '@/lib/time-entry-utils';
import { fifoPaymentStatuses, paidHourlyLineItemTotal, totalBillableAmount } from '@/lib/invoice-utils';
import { invoiceAmountPaid } from '@/lib/invoice-payments';
import { buildInvoiceData } from '@/lib/invoice-pdf/buildInvoiceData';
import { InvoicePdfIntegrityError } from '@/lib/invoice-pdf/resolveInvoicePdfBilling';
import { recordPortalEvent, getOrCreateSessionId } from '@/lib/portal-analytics';
import { checkPortalPin, pinFailureResponse } from '@/lib/portal-pin';
import { resolveProjectHourlyRate } from '@/lib/supabase/queries';
import { enabledModuleSet } from '@/lib/modules/server';
import { createPmClient } from '@/lib/supabase/pm-client';
import { signFileUrls } from '@/lib/storage/sign-stored-file';
// The portal's files live in private buckets: its page gets links that last
// an hour, and asks /api/portal/[token]/links for fresh ones before then.
import { PORTAL_LINK_SECONDS } from '@/lib/portal-file-links';

/**
 * Pause duration within an entry: the part of the [start_time, end_time] span
 * that wasn't worked. Always 0 for single-segment entries. For multi-segment
 * entries it captures the gaps the client sees as "42m break" so the visible
 * time range reconciles with the worked hours.
 */
function getPausedSeconds(te: TimeEntry): number {
  if (!te.end_time) return 0;
  const spanMs = new Date(te.end_time).getTime() - new Date(te.start_time).getTime();
  const workedMs = getWorkedMs(te);
  return Math.max(0, Math.round((spanMs - workedMs) / 1000));
}

/**
 * Normalize a completed entry's segments into the portal-safe shape: a non-
 * empty list of closed intervals. Filters out any lingering open segment
 * defensively (shouldn't exist on a stopped entry, but the filter prevents a
 * crash if the DB invariant is ever violated). Falls back to a single segment
 * spanning start_time → end_time for legacy rows that pre-date the segments
 * column backfill.
 */
function getPortalSegments(te: TimeEntry): { start: string; end: string }[] {
  const closed = (te.segments || [])
    .filter((s): s is { start: string; end: string } => s.end !== null);
  if (closed.length > 0) return closed;
  if (te.end_time) return [{ start: te.start_time, end: te.end_time }];
  return [];
}

function computeTimelineProgress(
  startDate: string | null,
  dueDate: string | null,
  status: string,
): { percent: number; days_remaining: number | null; is_overdue: boolean } | null {
  if (status === 'completed') return { percent: 100, days_remaining: 0, is_overdue: false };
  if (!startDate || !dueDate) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const start = new Date(startDate);
  start.setHours(0, 0, 0, 0);
  const due = new Date(dueDate);
  due.setHours(0, 0, 0, 0);
  const total = due.getTime() - start.getTime();
  const elapsed = now.getTime() - start.getTime();
  if (total <= 0) return { percent: 100, days_remaining: 0, is_overdue: false };
  const percent = Math.min(100, Math.max(0, Math.round((elapsed / total) * 100)));
  const daysRemaining = Math.ceil((due.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
  return { percent, days_remaining: daysRemaining, is_overdue: daysRemaining < 0 };
}

function getServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) {
    // Fallback to anon key for demo mode or when service key isn't set
    return createPmClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  }
  return createPmClient(url, key);
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token: rawToken } = await params;
  const token = rawToken.toLowerCase();
  // The workspace region: invoice PDFs are written in its locale, each in
  // the invoice's own currency. The portal page formats with the same region
  // (the root layout's RegionProvider), so a client sees what the team sees.
  const [brand, region] = await Promise.all([getBrand(), getRegion()]);

  // Demo mode: return mock data for demo tokens
  const isDemo = process.env.NEXT_PUBLIC_DEMO_MODE === 'true' || request.nextUrl.searchParams.get('demo') === 'true';
  if (isDemo) {
    return handleDemoMode(token, request, brand, region);
  }

  const supabase = getServiceClient();

  // With the Client portal switched off every link answers like an unknown one.
  const modules = await enabledModuleSet(supabase);
  if (!modules.has('portal')) {
    return NextResponse.json({ error: 'Portal not found' }, { status: 404 });
  }

  // Find portal settings by token
  const { data: settings, error: settingsError } = await supabase
    .from('portal_settings')
    .select('*, project:projects!inner(id)')
    .eq('token', token)
    // A project in Trash has no portal; it comes back when the project is restored.
    .is('project.deleted_at', null)
    .maybeSingle();

  if (settingsError || !settings) {
    return NextResponse.json({ error: 'Portal not found' }, { status: 404 });
  }

  if (!settings.enabled) {
    return NextResponse.json({ error: 'Portal is disabled' }, { status: 404 });
  }

  // Each section also needs its own module: one that is switched off is left
  // out whatever the portal's show_* settings say. Rates, invoices and
  // payment status are billing; hours are time; client logins are credentials.
  const billingOn = modules.has('billing');
  const timeOn = modules.has('time');
  const showHours = !!settings.show_hours && timeOn;
  const showInvoices = !!settings.show_invoices && billingOn;
  const showCredentials = !!settings.show_credentials && modules.has('credentials');

  const pinCheck = await checkPortalPin({ supabase, request, token, settings });
  if (!pinCheck.ok) {
    // Minimal branding for the PIN screen
    const { data: proj } = await supabase
      .from('projects')
      .select('name')
      .eq('id', settings.project_id)
      .is('deleted_at', null)
      .single();

    return pinFailureResponse(pinCheck, {
      branding: {
        logo_url: settings.logo_url || '',
        accent_color: settings.accent_color || brand.colors.brand[500],
        project_name: proj?.name || '',
        welcome_message: settings.welcome_message || '',
      },
    });
  }

  // Fetch project (include billing fields + per-project PDF options used by
  // the invoice PDF builder)
  const { data: project } = await supabase
    .from('projects')
    .select('id, name, color, description, start_date, due_date, status, hourly_tracking, hourly_rate, tax_rate, billing_address, billing_email, invoice_pdf_options')
    .eq('id', settings.project_id)
    .is('deleted_at', null)
    .single();

  if (!project) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }
  const currentHourlyRate = project.hourly_tracking && billingOn
    ? await resolveProjectHourlyRate(supabase, project.id, new Date().toISOString(), project.hourly_rate ?? 0)
    : 0;

  // Compute timeline-based progress
  const timelineProgress = computeTimelineProgress(project.start_date, project.due_date, project.status);

  // Fetch external entity files for this project
  let files: PortalData['files'] = [];
  if (settings.show_files) {
    const { data: entityFiles } = await supabase
      .from('entity_files')
      .select('id, name, file_url, file_size, mime_type')
      .eq('entity_type', 'project')
      .eq('entity_id', settings.project_id)
      .eq('visibility', 'external')
      .is('deleted_at', null)
      .order('created_at', { ascending: false });

    files = await signFileUrls(supabase, (entityFiles || []).map((f: any) => ({
      id: f.id,
      name: f.name,
      file_url: f.file_url,
      file_size: f.file_size,
      mime_type: f.mime_type,
    })), PORTAL_LINK_SECONDS);
  }

  // Fetch invoices once. We need them for the invoices section AND, on hourly
  // projects, to compute per-entry payment status for the Hours section.
  const needsInvoices = billingOn && (showInvoices || (showHours && project.hourly_tracking));
  let allInvoices: ProjectInvoice[] = [];
  if (needsInvoices) {
    const { data: invoiceData } = await supabase
      .from('project_invoices')
      .select('*, invoice_time_entry_allocations(*), invoice_payments(*)')
      .eq('project_id', settings.project_id)
      .neq('status', 'draft')
      .is('deleted_at', null)
      .is('invoice_payments.deleted_at', null)
      .order('date', { ascending: false });
    allInvoices = (invoiceData || []).map((row) => ({
      ...row,
      time_allocations: (row as ProjectInvoice & {
        invoice_time_entry_allocations?: ProjectInvoice['time_allocations'];
      }).invoice_time_entry_allocations ?? [],
      invoice_time_entry_allocations: undefined,
      payments: ((row as { invoice_payments?: InvoicePayment[] }).invoice_payments ?? [])
        .map((payment) => ({ ...payment, amount: Number(payment.amount) })),
      invoice_payments: undefined,
    })) as ProjectInvoice[];
  }

  // Fetch time entries with member names (exclude running timers)
  // Always fetch when show_hours OR (show_invoices + hourly_tracking) for billing calculations
  const needsHours = timeOn && (showHours || (showInvoices && project.hourly_tracking));
  let hours: PortalData['hours'] = { total_hours: 0, entries: [] };
  // Hoisted out of the `needsHours` block so the invoice-PDF builder below can
  // attach the time-log page when the project enables it. The PDF resolves
  // invoiced entries by allocation, so it keeps every stopped entry; the hours
  // list and the balance only ever see client-billable time.
  let portalTimeEntries: TimeEntry[] = [];
  let billableTimeEntries: TimeEntry[] = [];
  let portalTeam: { id: string; name: string }[] = [];
  let portalTasks: { id: string; title: string }[] = [];
  if (needsHours) {
    const { data: stoppedEntries } = await supabase
      .from('project_time_entries')
      .select('id, start_time, end_time, segments, description, member_id, hourly_rate, work_type, approval_status')
      .eq('project_id', settings.project_id)
      .not('end_time', 'is', null)
      .is('deleted_at', null)
      .order('start_time', { ascending: false });

    // Task links and titles name the invoices' per-task lines: read for the
    // entries those invoices billed only, and never failing the portal.
    const taskContext = await withInvoiceTaskContext(supabase, (stoppedEntries ?? []) as unknown as TimeEntry[], showInvoices ? allInvoices : []);
    portalTimeEntries = taskContext.entries;
    portalTasks = taskContext.tasks;
    billableTimeEntries = portalTimeEntries.filter(isClientBillable);
    const timeEntries = billableTimeEntries;

    if (portalTimeEntries.length > 0) {
      const memberIds = [...new Set(portalTimeEntries.map(te => te.member_id))];
      const { data: members } = await supabase
        .from('team_members')
        .select('id, name')
        .in('id', memberIds);

      portalTeam = (members || []) as { id: string; name: string }[];
      const memberMap = new Map((members || []).map((m: any) => [m.id, m.name]));

      // FIFO payment status (oldest entry drained first against paid hourly $).
      // Only meaningful on hourly projects with a rate set (none with billing off).
      const hourlyRate = currentHourlyRate;
      const paymentMap = (project.hourly_tracking && hourlyRate > 0)
        ? fifoPaymentStatuses(
            [...timeEntries]
              .sort((a: any, b: any) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime())
              .map((te: any) => ({ id: te.id, hours: getWorkedHours(te as TimeEntry), hourly_rate: te.hourly_rate })),
            paidHourlyLineItemTotal(allInvoices),
            hourlyRate,
          )
        : new Map();

      hours = {
        total_hours: timeEntries.reduce((sum: number, te: any) => sum + getWorkedHours(te as TimeEntry), 0),
        entries: showHours ? timeEntries.map((te) => ({
          id: te.id,
          start_time: te.start_time,
          // Stopped entries only: the query above leaves running timers out.
          end_time: te.end_time as string,
          hours: getWorkedHours(te),
          paused_seconds: getPausedSeconds(te),
          segments: getPortalSegments(te),
          description: te.description,
          member_name: memberMap.get(te.member_id) || 'Unknown',
          payment_status: paymentMap.get(te.id) ?? null,
        })) : [],
      };
    }
  }

  // Fetch client-submitted credentials
  let credentials_submitted: PortalData['credentials_submitted'] = [];
  if (showCredentials) {
    const { data: creds } = await supabase
      .from('project_credentials')
      .select('id, label, category, created_at, updated_at')
      .eq('project_id', settings.project_id)
      .eq('submitted_by_client', true)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });
    credentials_submitted = (creds || []).map((c: any) => ({
      id: c.id,
      label: c.label,
      category: c.category,
      created_at: c.created_at,
      updated_at: c.updated_at,
    }));
  }
  const credentials_submitted_count = credentials_submitted.length;

  // Project the already-loaded invoice rows down to what the client needs.
  const invoices: PortalData['invoices'] = showInvoices
    ? await signFileUrls(supabase, allInvoices.map((i: any) => ({
        id: i.id,
        invoice_number: i.invoice_number,
        amount: i.amount,
        currency: i.currency ?? null,
        status: i.status,
        invoice_type: i.invoice_type,
        line_items: Array.isArray(i.line_items) ? i.line_items : [],
        date: i.date,
        due_date: i.due_date,
        paid_date: i.paid_date,
        description: i.description,
        file_url: i.file_url,
        file_name: i.file_name,
        file_size: i.file_size,
        mime_type: i.mime_type,
        paid_amount: invoiceAmountPaid(i, project.tax_rate ?? null),
      })), PORTAL_LINK_SECONDS)
    : [];

  // Pre-build per-invoice PDF data so the portal can render the same preview
  // the admin sees. Done server-side so the portal doesn't need access to
  // business_settings / primary_contact rows directly.
  const invoice_pdfs: Record<string, InvoicePdfData> = {};
  const invoice_pdf_errors: Record<string, string> = {};
  if (showInvoices && allInvoices.length > 0) {
    const [{ data: bizSettings }, { data: primaryClientLink }] = await Promise.all([
      supabase.from('business_settings').select('*').limit(1).maybeSingle(),
      // The client billed is a contact: with Contacts off the PDF leaves them off.
      modules.has('contacts')
        ? supabase
            .from('project_contacts')
            .select('contact_id, contact:contacts!inner(*)')
            .eq('project_id', settings.project_id)
            .eq('is_primary_client', true)
            // A contact in Trash is no longer the one billed.
            .is('contact.deleted_at', null)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    const primaryContact = (primaryClientLink as any)?.contact as Contact | undefined;
    const businessSettings = (bizSettings ?? null) as BusinessSettings | null;
    const origin = request.nextUrl.origin;

    // Merge the admin's per-project toggles, then force-hide the sender
    // line (clients shouldn't see whoever's logged into the admin).
    const projectOptions = ((project as { invoice_pdf_options?: Partial<InvoicePdfOptions> }).invoice_pdf_options) ?? {};
    const portalOptions: Partial<InvoicePdfOptions> = { ...projectOptions, showSenderName: false };

    for (const inv of allInvoices) {
      try {
        invoice_pdfs[inv.id] = buildInvoiceData({
          invoice: inv,
          project: project as Project,
          primaryContact,
          businessSettings,
          // Portal previews don't carry a logged-in admin's identity.
          senderName: '',
          brand,
          region,
          portalUrl: `${origin}/portal/${token}?invoice=${encodeURIComponent(inv.invoice_number)}`,
          options: portalOptions,
          timeEntries: portalTimeEntries,
          projectInvoices: allInvoices,
          team: portalTeam,
          tasks: portalTasks,
        });
      } catch (error) {
        invoice_pdf_errors[inv.id] = error instanceof InvoicePdfIntegrityError
          ? error.message
          : 'The PDF could not be verified against the invoice billing data.';
      }
    }
  }

  // Fetch portal updates with author names and attachments
  let updates: PortalData['updates'] = [];
  if (settings.show_updates) {
    const { data: portalUpdates } = await supabase
      .from('portal_updates')
      .select('id, title, content, update_type, author_id, pinned, created_at')
      .eq('project_id', settings.project_id)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });

    if (portalUpdates && portalUpdates.length > 0) {
      const authorIds = [...new Set(portalUpdates.map((u: any) => u.author_id).filter(Boolean))];
      const { data: authors } = authorIds.length > 0
        ? await supabase.from('team_members').select('id, name').in('id', authorIds)
        : { data: [] };

      const authorMap = new Map((authors || []).map((a: any) => [a.id, a.name]));

      // Fetch attachments for all updates
      const updateIds = portalUpdates.map((u: any) => u.id);
      const { data: storedAttachments } = await supabase
        .from('portal_update_attachments')
        .select('id, update_id, name, file_url, file_size, mime_type')
        .in('update_id', updateIds)
        .is('deleted_at', null)
        .order('created_at', { ascending: true });
      const allAttachments = await signFileUrls(supabase, storedAttachments || [], PORTAL_LINK_SECONDS);

      const attachmentMap = new Map<string, typeof allAttachments>();
      for (const att of allAttachments || []) {
        const list = attachmentMap.get(att.update_id) || [];
        list.push(att);
        attachmentMap.set(att.update_id, list);
      }

      updates = portalUpdates.map((u: any) => ({
        id: u.id,
        title: u.title,
        content: u.content,
        update_type: u.update_type,
        author_name: authorMap.get(u.author_id) || 'Team',
        pinned: u.pinned,
        created_at: u.created_at,
        attachments: (attachmentMap.get(u.id) || []).map((a: any) => ({
          id: a.id,
          name: a.name,
          file_url: a.file_url,
          file_size: a.file_size,
          mime_type: a.mime_type,
        })),
      }));
    }
  }

  const portalData: PortalData = {
    project: {
      name: project.name,
      color: project.color,
      description: project.description,
      start_date: project.start_date,
      due_date: project.due_date,
      status: project.status,
    },
    settings: {
      welcome_message: settings.welcome_message,
      logo_url: settings.logo_url,
      accent_color: settings.accent_color,
      show_progress: settings.show_progress,
      show_files: settings.show_files,
      show_hours: showHours,
      show_updates: settings.show_updates ?? true,
      show_credentials: showCredentials,
      show_invoices: showInvoices,
      section_order: (settings.section_order as PortalSectionKey[] | null) ?? [...DEFAULT_SECTION_ORDER],
    },
    progress: timelineProgress ?? { percent: 0, days_remaining: null, is_overdue: false },
    files,
    hours,
    updates,
    billing: billingOn && project.hourly_tracking ? {
      hourly_tracking: true,
      hourly_rate: currentHourlyRate,
      total_hours: hours.total_hours,
      billable_total: totalBillableAmount(
        billableTimeEntries.map(te => ({ id: te.id, hours: getWorkedHours(te), hourly_rate: te.hourly_rate })),
        currentHourlyRate,
      ),
    } : null,
    credentials_submitted_count,
    credentials_submitted,
    invoices,
    invoice_pdfs,
    invoice_pdf_errors,
  };

  await recordPortalEvent({
    supabase,
    request,
    token,
    portalSettingsId: settings.id,
    projectId: settings.project_id,
    sessionId: getOrCreateSessionId(request),
    eventType: 'portal_view',
  });

  return NextResponse.json(portalData);
}

function handleDemoMode(token: string, request: NextRequest, brand: Brand, region: Region) {
  // Look up portal settings by token from demo data
  const settings = demoPortalSettings.find(ps => ps.token === token);
  if (!settings || !settings.enabled) {
    return NextResponse.json({ error: 'Portal not found' }, { status: 404 });
  }

  const project = demoProjects.find(p => p.id === settings.project_id);
  if (!project) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }

  // Check PIN (prefer header, fall back to query param)
  if (settings.pin) {
    const pin = request.headers.get('x-portal-pin');
    if (!pin || pin !== settings.pin) {
      return NextResponse.json({
        error: pin ? 'Invalid PIN' : 'PIN required',
        pin_required: true,
        branding: {
          logo_url: settings.logo_url || '',
          accent_color: settings.accent_color || brand.colors.brand[500],
          project_name: project.name || '',
          welcome_message: settings.welcome_message || '',
        },
      }, { status: 401 });
    }
  }

  // Compute timeline-based progress from demo project dates
  const demoProgress = computeTimelineProgress(project.start_date, project.due_date, project.status);

  // Build files from external entity files for this project
  const files: PortalData['files'] = settings.show_files
    ? demoEntityFiles
        .filter(f => f.entity_type === 'project' && f.entity_id === settings.project_id && f.visibility === 'external')
        .map(f => ({ id: f.id, name: f.name, file_url: f.file_url, file_size: f.file_size, mime_type: f.mime_type }))
    : [];

  // Demo invoices are needed both for the invoices section and (on hourly
  // projects) to compute per-entry payment status for the Hours section.
  const demoActiveInvoices = demoProjectInvoices.filter(
    i => i.project_id === settings.project_id && i.status !== 'draft',
  ) as ProjectInvoice[];

  // Build hours from demo data (exclude running timers)
  // Always compute when show_hours OR (show_invoices + hourly_tracking) for billing calculations
  const demoNeedsHours = settings.show_hours || (settings.show_invoices && project.hourly_tracking);
  let hours: PortalData['hours'] = { total_hours: 0, entries: [] };
  if (demoNeedsHours) {
    const projectEntries = demoTimeEntries.filter(te => te.project_id === settings.project_id && isClientBillable(te));
    const hourlyRate = project.hourly_rate ?? 0;
    const paymentMap = (project.hourly_tracking && hourlyRate > 0)
      ? fifoPaymentStatuses(
          [...projectEntries]
            .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime())
            .map(te => ({ id: te.id, hours: getWorkedHours(te), hourly_rate: te.hourly_rate })),
          paidHourlyLineItemTotal(demoActiveInvoices),
          hourlyRate,
        )
      : new Map();

    hours = {
      total_hours: projectEntries.reduce((sum, te) => sum + getWorkedHours(te), 0),
      entries: settings.show_hours ? projectEntries.map(te => {
        const member = demoTeam.find(m => m.id === te.member_id);
        return {
          id: te.id,
          start_time: te.start_time,
          end_time: te.end_time!,
          hours: getWorkedHours(te),
          paused_seconds: getPausedSeconds(te),
          segments: getPortalSegments(te),
          description: te.description,
          member_name: member?.name || 'Unknown',
          payment_status: paymentMap.get(te.id) ?? null,
        };
      }) : [],
    };
  }

  // Build updates from demo data
  let updates: PortalData['updates'] = [];
  if (settings.show_updates !== false) {
    updates = demoPortalUpdates
      .filter(u => u.project_id === settings.project_id)
      .map(u => {
        const author = demoTeam.find(m => m.id === u.author_id);
        const attachments = demoPortalUpdateAttachments
          .filter(a => a.update_id === u.id)
          .map(a => ({ id: a.id, name: a.name, file_url: a.file_url, file_size: a.file_size, mime_type: a.mime_type }));
        return {
          id: u.id,
          title: u.title,
          content: u.content,
          update_type: u.update_type,
          author_name: author?.name || 'Team',
          pinned: u.pinned,
          created_at: u.created_at,
          attachments,
        };
      });
  }

  // Project the already-loaded demo invoice rows down to what the client needs.
  const invoices: PortalData['invoices'] = settings.show_invoices
    ? demoActiveInvoices.map(i => ({ id: i.id, invoice_number: i.invoice_number, amount: i.amount, currency: i.currency ?? null, status: i.status, invoice_type: i.invoice_type, line_items: i.line_items ?? [], date: i.date, due_date: i.due_date, paid_date: i.paid_date, description: i.description, file_url: i.file_url, file_name: i.file_name, file_size: i.file_size, mime_type: i.mime_type }))
    : [];

  // Demo-mode invoice_pdfs — empty stub since demo doesn't carry full
  // business/contact metadata. Portal still renders cards; clicking opens an
  // empty preview gracefully.
  const invoice_pdfs: Record<string, InvoicePdfData> = {};
  const invoice_pdf_errors: Record<string, string> = {};
  if (settings.show_invoices && demoActiveInvoices.length > 0) {
    const origin = request.nextUrl.origin;
    for (const inv of demoActiveInvoices) {
      invoice_pdfs[inv.id] = buildInvoiceData({
        invoice: inv,
        project: project as Project,
        primaryContact: undefined,
        businessSettings: null,
        senderName: '',
        brand,
        region,
        portalUrl: `${origin}/portal/${token}?invoice=${encodeURIComponent(inv.invoice_number)}`,
        options: { showSenderName: false },
        projectInvoices: demoActiveInvoices,
      });
    }
  }

  const portalData: PortalData = {
    project: {
      name: project.name,
      color: project.color,
      description: project.description,
      start_date: project.start_date,
      due_date: project.due_date,
      status: project.status,
    },
    settings: {
      welcome_message: settings.welcome_message,
      logo_url: settings.logo_url,
      accent_color: settings.accent_color,
      show_progress: settings.show_progress,
      show_files: settings.show_files,
      show_hours: settings.show_hours,
      show_updates: settings.show_updates ?? true,
      show_credentials: settings.show_credentials ?? false,
      show_invoices: settings.show_invoices ?? false,
      section_order: settings.section_order ?? [...DEFAULT_SECTION_ORDER],
    },
    progress: demoProgress ?? { percent: 0, days_remaining: null, is_overdue: false },
    files,
    hours,
    updates,
    billing: project.hourly_tracking ? {
      hourly_tracking: true,
      hourly_rate: project.hourly_rate ?? 0,
      total_hours: hours.total_hours,
      billable_total: totalBillableAmount(
        demoTimeEntries
          .filter(te => te.project_id === settings.project_id && isClientBillable(te))
          .map(te => ({ id: te.id, hours: getWorkedHours(te), hourly_rate: te.hourly_rate })),
        project.hourly_rate ?? 0,
      ),
    } : null,
    credentials_submitted_count: 0,
    credentials_submitted: [],
    invoices,
    invoice_pdfs,
    invoice_pdf_errors,
  };

  return NextResponse.json(portalData);
}
