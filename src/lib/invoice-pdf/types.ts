import type { InvoiceLineItem, InvoiceStatus } from '@/lib/types';
import type { InvoiceTaskGroup } from '@/lib/invoice-task-lines';

/**
 * Which canvas the document is drawn on. `dark` is the brand's own (the
 * website, the portal and the emails) and is what screens get; `paper` is the
 * same layout on white for anyone who prints or files a copy.
 */
export type InvoicePdfTheme = 'dark' | 'paper';

export interface InvoicePdfRateBreakdown {
  hourlyRate: number;
  hours: number;
  amount: number;
}

export interface InvoicePdfLineItem extends InvoiceLineItem {
  /** Exact mapped hours. Null means the hourly row is intentionally custom. */
  quantity: number | null;
  /** A formatted rate in the invoice's currency, "Mixed", or "Custom". */
  rateLabel: string;
  allocationStatus: 'exact' | 'custom';
  rateBreakdown: InvoicePdfRateBreakdown[];
}

/**
 * Per-invoice rendering toggles. Required elements (parties, items table,
 * totals, dates) are always rendered; these flags only gate optional/decorative
 * pieces. Defaults are all `true` so the document looks identical to the
 * curated design unless the user opts something out.
 */
export interface InvoicePdfOptions {
  showLogo: boolean;
  /** Retired: the page no longer draws a top bar. Kept because the key is
   *  persisted in projects.invoice_pdf_options and older rows carry it. */
  showTopAccent: boolean;
  /** Retired: the diagonal PAID / OVERDUE / CANCELLED stamp is gone; the
   *  chip in the amount tile is the status mark. Kept for the same reason. */
  showStatusStamp: boolean;
  showSenderName: boolean;
  showLineCaptions: boolean;
  showPortalLink: boolean;
  showNotes: boolean;
  showPaymentInstructions: boolean;
  showFooter: boolean;
  /** Under the items, the hourly work one line per task, grouped by project
   *  (with a note where copies of an agent worked in parallel). Left out
   *  (the default), each invoice follows its own show_task_lines: on for
   *  invoices made since it existed, off for older ones, so they look as
   *  they did. Set on the project, it turns it on or off for every invoice. */
  showTaskLines?: boolean;
  /** Append a second page with the underlying time-entry log for hourly work.
   *  Off by default since older invoices and most clients won't expect it. */
  showTimeLogs: boolean;
}

export const DEFAULT_INVOICE_PDF_OPTIONS: InvoicePdfOptions = {
  showLogo: true,
  showTopAccent: true,
  showStatusStamp: true,
  showSenderName: true,
  showLineCaptions: true,
  showPortalLink: true,
  showNotes: true,
  showPaymentInstructions: true,
  showFooter: true,
  showTimeLogs: false,
};

/** A single time entry rendered on the optional time-logs page. */
export interface InvoicePdfTimeLogEntry {
  id: string;
  /** YYYY-MM-DD in local time, used for grouping rows by day. */
  dayKey: string;
  /** ISO datetime of the first segment's start. */
  startIso: string;
  /** ISO datetime of the last segment's end (always set; unfinalized entries are filtered out). */
  endIso: string;
  /** Decimal hours worked across all segments. */
  hours: number;
  hourlyRate: number;
  amount: number;
  description: string;
  /** Display name of the team member who logged the entry. Empty when unknown. */
  memberName: string;
}

/**
 * Self-contained data shape consumed by InvoiceDocument. Build this with
 * buildInvoiceData() so the PDF component itself stays a pure renderer.
 */
export interface InvoicePdfData {
  // Branding
  brandColor: string;
  /** The workspace's logo for light backgrounds, or null with none uploaded (the masthead shows the business name). */
  logoUrl: string | null;
  /** The logo drawn for dark backgrounds, used on the dark canvas. Falls back to logoUrl. */
  logoDarkUrl: string | null;

  // From (workspace business identity)
  business: {
    name: string;
    senderName: string; // logged-in user — appears under business name like "Bill To" pattern
    address: string;
    email: string;
    phone: string;
  };

  // Bill To (resolved from project + primary contact)
  billTo: {
    name: string;
    company: string;
    address: string;
    email: string;
  };

  // Invoice meta
  invoiceNumber: string;
  status: InvoiceStatus;
  issueDate: string;       // YYYY-MM-DD
  dueDate: string | null;  // YYYY-MM-DD
  paidDate: string | null; // YYYY-MM-DD
  paymentTerms: string;

  // Line items (subset shape we actually render)
  lineItems: InvoicePdfLineItem[];

  // Money
  /** ISO 4217: the invoice's own currency (the workspace's for rows stored before it had one). */
  currency: string;
  /** BCP 47: the workspace locale every amount and date on the PDF is written in. */
  locale: string;
  subtotal: number;
  taxRate: number | null; // percent (e.g., 8.5)
  taxAmount: number;
  total: number;

  // Optional, default-aware text content
  notes: string;               // per-invoice notes (or workspace default)
  paymentInstructions: string; // workspace-level
  /** Absolute URL to the project's client portal — null when not enabled. */
  portalUrl: string | null;

  // Generation timestamp (rendered in footer)
  generatedAt: string; // ISO

  // Per-invoice render toggles (logo, top bar, stamp, etc.)
  options: InvoicePdfOptions;

  /** Finalized time entries that fall within the invoice's hourly line-item
   *  date ranges. Sorted oldest-first. Empty when the invoice has no hourly
   *  line items, or when no entries match. The optional second page only
   *  renders when this is non-empty AND options.showTimeLogs is true. */
  timeLogEntries: InvoicePdfTimeLogEntry[];

  /** The hourly work by project, then task, from the same allocations as the
   *  hourly lines: their hours add up to those lines. Empty without them. */
  taskLines: InvoiceTaskGroup[];
}
