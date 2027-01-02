'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Loader2, X as XIcon, RotateCcw, Paperclip, FileText, ExternalLink, UserPlus } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { Popover } from '@/components/ui/Popover';
import { toast } from '@/components/ui/Toast';
import { EmptyState } from '@/components/ui/EmptyState';
import { demoInvoiceEmail } from '@/components/invoices/demo-invoice-email';
import { useBrand } from '@/lib/brand/context';
import { useDemo } from '@/lib/demo-context';
import { recipientAddress } from '@/lib/email/recipient-address';
import { useRegion } from '@/lib/region/context';
import { useApp } from '@/lib/store';
import type { ClientCommType, ClientCommunication } from '@/lib/types';

// ─── Slot configuration ──────────────────────────────────────────────────────

interface SlotField {
  key: string;
  label: string;
  kind: 'input' | 'textarea';
  rows?: number;
  hint?: string;
  placeholder?: string;
  optional?: boolean;
}

const SLOT_CONFIGS: Record<ClientCommType, { title: string; fields: SlotField[] }> = {
  portal_welcome: {
    title: 'Portal welcome email',
    fields: [
      { key: 'subject', label: 'Subject', kind: 'input' },
      { key: 'intro_paragraph', label: 'Intro paragraph', kind: 'textarea', rows: 3 },
      { key: 'welcome_message', label: 'Personal welcome (optional)', kind: 'textarea', rows: 3, optional: true },
      { key: 'features_heading', label: 'Features heading', kind: 'input' },
      { key: 'closing_note', label: 'Closing note (optional)', kind: 'textarea', rows: 2, optional: true },
    ],
  },
  project_summary: {
    title: 'Project summary email',
    fields: [
      { key: 'subject', label: 'Subject', kind: 'input' },
      { key: 'opening_line', label: 'Opening line', kind: 'textarea', rows: 2 },
      { key: 'custom_paragraph', label: 'Custom paragraph (optional)', kind: 'textarea', rows: 3, optional: true },
      { key: 'closing_line', label: 'Closing line', kind: 'input' },
    ],
  },
  invoice: {
    title: 'Invoice email',
    fields: [
      { key: 'subject', label: 'Subject', kind: 'input' },
      { key: 'opening_line', label: 'Opening line', kind: 'textarea', rows: 2 },
      { key: 'closing_line', label: 'Closing line', kind: 'input' },
    ],
  },
  budget_threshold: {
    title: 'Budget threshold alert',
    fields: [
      { key: 'subject', label: 'Subject', kind: 'input' },
      { key: 'alert_paragraph', label: 'Alert paragraph', kind: 'textarea', rows: 3 },
      { key: 'closing_line', label: 'Closing line', kind: 'input' },
    ],
  },
  dollar_interval: {
    title: 'Dollar interval alert',
    fields: [
      { key: 'subject', label: 'Subject', kind: 'input' },
      { key: 'alert_paragraph', label: 'Alert paragraph', kind: 'textarea', rows: 3 },
      { key: 'closing_line', label: 'Closing line', kind: 'input' },
    ],
  },
  budget_extended: {
    title: 'Budget update email',
    fields: [
      { key: 'subject', label: 'Subject', kind: 'input' },
      { key: 'alert_paragraph', label: 'Alert paragraph', kind: 'textarea', rows: 3 },
      { key: 'closing_line', label: 'Closing line', kind: 'input' },
    ],
  },
};

// ─── Types ───────────────────────────────────────────────────────────────────

export interface RenderContext {
  thresholdPct?: number;
  milestone?: number;
  oldBudget?: number;
  newBudget?: number;
  oldBudgetType?: 'hours' | 'amount';
  newBudgetType?: 'hours' | 'amount';
  invoiceId?: string;
}

interface PreviewResult {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  defaults: Record<string, string>;
  metadata: Record<string, unknown>;
  attachments?: PreviewAttachment[];
}

interface PreviewAttachment {
  filename: string;
  contentType: string;
  previewUrl: string;
}

export interface ClientEmailPreviewModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  /** Manual send (triggered from Communications tab) */
  manual?: {
    type: ClientCommType;
    context?: RenderContext;
  };
  /** Pending approval (from the log) */
  pending?: ClientCommunication;
  /** Read-only preview of a past (sent / failed / dismissed) communication */
  readonlyComm?: ClientCommunication;
  onCompleted?: () => void;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function contextFromPending(pending: ClientCommunication): RenderContext {
  const meta = pending.metadata || {};
  const oldT = meta.oldBudgetType;
  const newT = meta.newBudgetType;
  return {
    thresholdPct: typeof meta.threshold === 'number' ? meta.threshold : undefined,
    milestone: typeof meta.milestone === 'number' ? meta.milestone : undefined,
    oldBudget: typeof meta.oldBudget === 'number' ? meta.oldBudget : undefined,
    newBudget: typeof meta.newBudget === 'number' ? meta.newBudget : undefined,
    oldBudgetType: oldT === 'hours' || oldT === 'amount' ? oldT : undefined,
    newBudgetType: newT === 'hours' || newT === 'amount' ? newT : undefined,
    invoiceId: typeof meta.invoiceId === 'string' ? meta.invoiceId : undefined,
  };
}

function attachmentsFromMetadata(
  projectId: string,
  type: ClientCommType | undefined,
  metadata: Record<string, unknown> | undefined,
  fallbackInvoiceId?: string,
): PreviewAttachment[] {
  if (type !== 'invoice') return [];
  const invoiceId = typeof metadata?.invoiceId === 'string'
    ? metadata.invoiceId
    : fallbackInvoiceId;
  if (!invoiceId) return [];
  const filename = typeof metadata?.attachmentFilename === 'string'
    ? metadata.attachmentFilename
    : 'invoice.pdf';
  return [{
    filename,
    contentType: 'application/pdf',
    previewUrl: `/api/projects/${projectId}/invoices/${invoiceId}/pdf`,
  }];
}

// ─── Modal ───────────────────────────────────────────────────────────────────

interface Draft {
  overrides: Record<string, string>;
  to?: string[];
  cc: string[];
  bcc: string[];
}

// Only the initial draft can inherit a default To. Clearing it must never
// silently restore the primary contact returned by the preview API.
export function reviewedDraft(
  draft: Draft,
  result: Pick<PreviewResult, 'to' | 'cc' | 'bcc' | 'subject' | 'html' | 'defaults'>,
  signal: AbortSignal,
): Draft | null {
  if (signal.aborted || !result.subject?.trim() || !result.html?.trim() || !result.to?.length) return null;
  const to = draft.to ?? result.to;
  if (JSON.stringify([to, draft.cc, draft.bcc]) !== JSON.stringify([result.to, result.cc, result.bcc])) return null;
  return { ...draft, to, overrides: { ...result.defaults, ...draft.overrides } };
}

export default function ClientEmailPreviewModal(props: ClientEmailPreviewModalProps) {
  if (!props.open) return null;
  const key = JSON.stringify([props.projectId, props.manual, props.pending?.id, props.readonlyComm?.id]);
  return <EmailEditor key={key} {...props} />;
}

function EmailEditor(props: ClientEmailPreviewModalProps) {
  const { open, onClose, projectId, manual, pending, readonlyComm, onCompleted } = props;
  const { getContactsByProject, getPrimaryClient, getContact, getProject, projectInvoices, updateInvoice, refreshData } = useApp();
  const { isDemoMode } = useDemo();
  const brand = useBrand();
  const region = useRegion();

  const mode: 'manual' | 'pending' | 'readonly' = readonlyComm
    ? 'readonly'
    : pending
      ? 'pending'
      : 'manual';
  const type = (readonlyComm?.notification_type ?? pending?.notification_type ?? manual?.type) as
    | ClientCommType
    | undefined;
  const context = useMemo<RenderContext>(() => {
    if (readonlyComm) return contextFromPending(readonlyComm);
    if (pending) return contextFromPending(pending);
    return manual?.context || {};
  }, [readonlyComm, pending, manual?.context]);

  const config = type ? SLOT_CONFIGS[type] : null;

  const contactOptions = useMemo<ContactOption[]>(() => {
    return getContactsByProject(projectId)
      .map(pc => pc.contact)
      .filter((c): c is NonNullable<typeof c> => !!(c && c.email))
      .map(c => ({ email: c.email, name: c.name }));
  }, [getContactsByProject, projectId]);

  const [initialDraft] = useState<Draft>(() => ({
    overrides: pending?.slot_overrides ?? {},
    to: pending?.recipients?.to?.length ? pending.recipients.to : undefined,
    cc: pending?.recipients?.cc ?? [],
    bcc: pending?.recipients?.bcc ?? [],
  }));
  const [draft, setDraft] = useState(initialDraft);
  const { overrides, to = [], cc, bcc } = draft;
  const [reviewed, setReviewed] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(() => readonlyComm ? {
    to: readonlyComm.recipients?.to || [],
    cc: readonlyComm.recipients?.cc || [],
    bcc: readonlyComm.recipients?.bcc || [],
    subject: readonlyComm.subject || '',
    html: readonlyComm.rendered_html || '',
    text: ('rendered_text' in readonlyComm && typeof readonlyComm.rendered_text === 'string') ? readonlyComm.rendered_text : '',
    defaults: {},
    metadata: readonlyComm.metadata || {},
  } : null);
  const [previewError, setError] = useState<string | null>(null);
  // Nobody to send to: said once, with where to add them, in place of the editor.
  const [missingClient, setMissingClient] = useState<string | null>(null);
  const demoInvoice = isDemoMode && type === 'invoice' ? projectInvoices.find(row => row.id === context.invoiceId) : undefined;
  const demoClient = getPrimaryClient(projectId);
  const demo = isDemoMode && type === 'invoice' ? {
    invoice: demoInvoice, project: getProject(projectId), client: demoClient ? getContact(demoClient.contact_id) : undefined, brand, region,
  } : null;
  const demoRef = useRef(demo);
  useLayoutEffect(() => { demoRef.current = demo; });
  const error = draft.to?.length === 0 ? 'Add at least one recipient.' : previewError;
  const [submitting, setSubmitting] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [showCc, setShowCc] = useState(cc.length > 0);
  const [showBcc, setShowBcc] = useState(bcc.length > 0);
  const current = reviewed === draft && !!preview;
  const loadingPreview = !readonlyComm && !current && !error;
  const edit = (patch: Partial<Draft>) => {
    setDraft(prev => ({ ...prev, ...patch }));
    setError(null);
  };
  const attachments = useMemo<PreviewAttachment[]>(() => {
    if (preview?.attachments) return preview.attachments;
    return attachmentsFromMetadata(projectId, type, preview?.metadata, context.invoiceId);
  }, [context.invoiceId, preview, projectId, type]);

  // Each edit replaces the draft immediately, including during the debounce.
  // Keep the old iframe mounted for scroll continuity, but never submit it.
  useLayoutEffect(() => {
    if (!type || readonlyComm || reviewed === draft || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      try {
        const inDemo = demoRef.current;
        if (inDemo) {
          const answer = await demoInvoiceEmail({ ...inDemo, overrides: draft.overrides, recipients: { to: draft.to, cc: draft.cc, bcc: draft.bcc } });
          if (signal.aborted) return;
          if ('error' in answer) {
            if (answer.code) setMissingClient(answer.code);
            throw new Error(answer.error);
          }
          const snapshot = reviewedDraft(draft, answer, signal);
          if (!snapshot) throw new Error('Check the email content and recipients before sending.');
          setPreview(answer);
          setDraft(snapshot);
          setReviewed(snapshot);
          return;
        }
        const res = await fetch(`/api/projects/${projectId}/client-communications`, {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'preview', type, slotOverrides: draft.overrides, context,
            recipients: { to: draft.to, cc: draft.cc, bcc: draft.bcc },
          }),
        });
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok) {
          if (data.code) setMissingClient(data.code);
          throw new Error(data.error || 'Preview failed');
        }
        const snapshot = reviewedDraft(draft, data, signal);
        if (!snapshot) throw new Error('Check the email content and recipients before sending.');
        setPreview(data);
        setDraft(snapshot);
        setReviewed(snapshot);
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : 'Preview failed');
      }
    };
    const timer = setTimeout(run, draft === initialDraft ? 0 : 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [projectId, type, context, initialDraft, draft, reviewed, readonlyComm, error]);

  // Paint preview HTML imperatively into the iframe. First paint does a full
  // document.write; subsequent paints swap only <body> innerHTML so the
  // browser doesn't navigate, doesn't flash white, and keeps scroll position.
  useLayoutEffect(() => {
    if (!preview || !iframeRef.current) return;
    const doc = iframeRef.current.contentDocument;
    if (!doc) return;

    const hasContent = !!doc.body && doc.body.children.length > 0;

    if (!hasContent) {
      doc.open();
      doc.write(preview.html);
      doc.close();
      return;
    }

    try {
      const parsed = new DOMParser().parseFromString(preview.html, 'text/html');
      // Sync head only when it actually changed (rare; keeps text-only edits cheap).
      if (parsed.head.innerHTML !== doc.head.innerHTML) {
        doc.head.innerHTML = parsed.head.innerHTML;
      }
      doc.body.innerHTML = parsed.body.innerHTML;
    } catch {
      // Fallback: full rewrite if parsing/swap fails for any reason.
      doc.open();
      doc.write(preview.html);
      doc.close();
    }
  }, [preview]);

  const handleSlotChange = (key: string, value: string) => {
    edit({ overrides: { ...overrides, [key]: value } });
  };

  const resetSlot = (key: string) => {
    if (!preview?.defaults) return;
    handleSlotChange(key, preview.defaults[key] ?? '');
  };

  // An emailed draft is now sent: the list says so before the window closes.
  const finish = async (message: string, markedSent: boolean | undefined) => {
    if (type === 'invoice' && !isDemoMode) await refreshData(['invoices']);
    if (markedSent === false) {
      toast('error', 'The email went out, but the invoice could not be marked as sent. Choose Mark as sent in its menu.');
    } else {
      toast('success', message);
    }
    onCompleted?.();
    onClose();
  };

  const handleSend = async () => {
    if (!type || !current || submitting) return;
    if (to.length === 0) {
      toast('error', 'Add at least one recipient');
      return;
    }
    setSubmitting(true);
    try {
      if (isDemoMode && type === 'invoice') {
        if (demoInvoice?.status === 'draft') await updateInvoice(demoInvoice.id, { status: 'sent' });
        await finish(`Invoice sent to ${to.join(', ')} (demo, no email went out)`, true);
        return;
      }
      const res = await fetch(`/api/projects/${projectId}/client-communications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send',
          type,
          slotOverrides: overrides,
          context,
          recipients: { to, cc, bcc },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast('error', data.error || 'Failed to send email');
      } else {
        await finish(type === 'invoice' ? `Invoice sent to ${to.join(', ')}` : 'Email sent to client', data.markedSent);
      }
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Failed to send email');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApprove = async () => {
    if (!pending || !current || submitting) return;
    if (to.length === 0) {
      toast('error', 'Add at least one recipient');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/client-communications/${pending.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve',
          slotOverrides: overrides,
          recipients: { to, cc, bcc },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast('error', data.error || 'Failed to approve');
      } else {
        await finish('Email approved and sent', data.markedSent);
      }
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Failed to approve');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDismiss = async () => {
    if (!pending) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/client-communications/${pending.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dismiss' }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast('error', data.error || 'Failed to dismiss');
      } else {
        toast('success', 'Pending email dismissed');
        onCompleted?.();
        onClose();
      }
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Failed to dismiss');
    } finally {
      setSubmitting(false);
    }
  };

  if (!type || !config) return null;

  const modalTitle =
    mode === 'readonly'
      ? `Preview: ${config.title}`
      : mode === 'pending'
        ? `Review: ${config.title}`
        : type === 'invoice' ? 'Send invoice' : config.title;
  const showsInvoiceAttachment = type === 'invoice';
  const sendsDraft = mode !== 'readonly' && type === 'invoice'
    && projectInvoices.some(row => row.id === context.invoiceId && row.status === 'draft');

  if (missingClient) {
    return (
      <Modal isOpen={open} onClose={onClose} title={modalTitle} size="md" cancelLabel="Close">
        <EmptyState
          compact
          icon={<UserPlus />}
          title={missingClient === 'NO_CLIENT' ? 'No client on this project' : 'No client email'}
          description={missingClient === 'NO_CLIENT'
            ? 'Add the primary client in the project settings, then send this invoice.'
            : 'Add a bill to email with Edit on the Billing tab, or an email on its primary client, then send this invoice.'}
          action={missingClient === 'NO_CLIENT'
            ? <Button href={`/projects/${projectId}?tab=settings`} size="sm">Open project settings</Button>
            : <Button href={`/projects/${projectId}?tab=billing`} size="sm" onClick={onClose}>Open Billing</Button>}
        />
      </Modal>
    );
  }

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={modalTitle}
      size="full"
      primaryAction={mode === 'readonly' ? undefined : {
        label: submitting ? 'Sending' : type === 'invoice' ? 'Send invoice' : 'Send email',
        onClick: () => void (mode === 'pending' ? handleApprove() : handleSend()),
        disabled: !current || submitting,
        busy: submitting,
      }}
    >
      {error && (
        <div className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/15 px-3 py-2 text-sm text-rose-300">
          <span role="alert">{error}</span>
          {draft.to?.length !== 0 && <Button variant="ghost" size="sm" onClick={() => setError(null)}>Try again</Button>}
        </div>
      )}

      <div
        className={
          mode === 'readonly'
            ? 'grid grid-cols-1 gap-4'
            : 'grid grid-cols-1 gap-4 lg:grid-cols-2'
        }
      >
        {/* Left: slot editors + meta. Hidden in readonly mode — the sent
            email is immutable, so there's nothing to edit. */}
        {mode !== 'readonly' && (
        <div className="flex flex-col gap-3">
          <div className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 space-y-2">
            <RecipientRow
              label="To"
              value={to}
              onChange={value => edit({ to: value })}
              contactOptions={contactOptions}
              excludeEmails={[...cc, ...bcc]}
              disabled={submitting}
            />
            {showCc ? (
              <RecipientRow
                label="Cc"
                value={cc}
                onChange={value => edit({ cc: value })}
                contactOptions={contactOptions}
                excludeEmails={[...to, ...bcc]}
                disabled={submitting}
                onRemove={() => { edit({ cc: [] }); setShowCc(false); }}
              />
            ) : null}
            {showBcc ? (
              <RecipientRow
                label="Bcc"
                value={bcc}
                onChange={value => edit({ bcc: value })}
                contactOptions={contactOptions}
                excludeEmails={[...to, ...cc]}
                disabled={submitting}
                onRemove={() => { edit({ bcc: [] }); setShowBcc(false); }}
              />
            ) : null}
            {(!showCc || !showBcc) && (
              <div className="flex items-center gap-3 pl-10 text-[11px]">
                {!showCc && (
                  <button
                    type="button"
                    onClick={() => setShowCc(true)}
                    className="text-zinc-400 hover:text-brand-300 transition-colors"
                    disabled={submitting}
                  >
                    + Add Cc
                  </button>
                )}
                {!showBcc && (
                  <button
                    type="button"
                    onClick={() => setShowBcc(true)}
                    className="text-zinc-400 hover:text-brand-300 transition-colors"
                    disabled={submitting}
                  >
                    + Add Bcc
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3">
            {config.fields.map(field => (
              <SlotEditor
                key={field.key}
                field={field}
                value={overrides[field.key] ?? ''}
                defaultValue={preview?.defaults?.[field.key] ?? ''}
                onChange={v => handleSlotChange(field.key, v)}
                onReset={() => resetSlot(field.key)}
                disabled={submitting}
              />
            ))}
            {showsInvoiceAttachment ? (
              <AttachmentPreviewList attachments={attachments} />
            ) : null}
            {sendsDraft && <p className="text-xs text-zinc-400">Sending it also marks the invoice as sent.</p>}
          </div>
        </div>
        )}

        {/* Right: live preview */}
        <div className="flex min-h-[520px] flex-col rounded-lg border border-white/[0.08] bg-white/[0.06]">
          {mode === 'readonly' && readonlyComm && (
            <div className="border-b border-white/[0.08] bg-surface-raised px-3 py-2 text-xs text-zinc-300 space-y-1">
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                <span className="text-zinc-500">To</span>
                <span className="text-zinc-300 break-all">
                  {(readonlyComm.recipients?.to || []).join(', ') || 'unknown'}
                </span>
              </div>
              {(readonlyComm.recipients?.cc?.length ?? 0) > 0 && (
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <span className="text-zinc-500">Cc</span>
                  <span className="text-zinc-300 break-all">
                    {(readonlyComm.recipients!.cc as string[]).join(', ')}
                  </span>
                </div>
              )}
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                <span className="text-zinc-500">Subject</span>
                <span className="text-zinc-300">
                  {readonlyComm.subject || '(no subject)'}
                </span>
              </div>
            </div>
          )}
          <div className="flex items-center justify-between border-b border-white/[0.08] bg-surface-raised px-3 py-2 text-xs text-zinc-300">
            <span role="status">{preview && !readonlyComm && !current ? 'Previous preview' : 'Preview'}</span>
            {loadingPreview && (
              <span className="flex items-center gap-1">
                <Loader2 size={12} className="animate-spin" />
                Rendering
              </span>
            )}
          </div>
          <div className="flex-1 overflow-hidden p-2">
            {preview ? (
              <iframe
                ref={iframeRef}
                title="Email preview"
                className="h-full min-h-[480px] w-full rounded-md border border-white/[0.08] bg-surface-raised"
                // allow-same-origin lets us write the new HTML into the same
                // document instead of navigating, which avoids the white flash
                // and preserves scroll. allow-scripts is intentionally omitted
                // so email HTML still cannot execute any JS.
                sandbox="allow-same-origin"
              />
            ) : (
              <div className="flex h-full min-h-[480px] items-center justify-center text-sm text-zinc-400">
                {loadingPreview ? 'Loading preview' : error ? 'Preview unavailable' : ''}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* A pending email can be dismissed instead of sent; Cancel only closes. */}
      {mode === 'pending' && (
        <div className="mt-4 flex justify-start">
          <Button variant="ghost" size="sm" onClick={handleDismiss} disabled={submitting} icon={<XIcon size={14} />}>
            Dismiss this email
          </Button>
        </div>
      )}
    </Modal>
  );
}

// ─── RecipientRow ────────────────────────────────────────────────────────────

function AttachmentPreviewList({ attachments }: { attachments: PreviewAttachment[] }) {
  if (attachments.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-surface-raised px-3 py-2 text-xs text-zinc-300">
        <Paperclip size={13} className="text-zinc-500" aria-hidden="true" />
        <span>Invoice PDF attaches automatically when this email sends.</span>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-white/[0.08] bg-surface-raised px-3 py-2">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
        <Paperclip size={12} aria-hidden="true" />
        <span>Attachments</span>
      </div>
      <div className="flex flex-col gap-1.5">
        {attachments.map(attachment => (
          <a
            key={`${attachment.previewUrl}:${attachment.filename}`}
            href={attachment.previewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-w-0 items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-2 text-xs text-zinc-300 transition-colors hover:border-brand-500/30 hover:bg-brand-500/15 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            <FileText size={14} className="shrink-0 text-zinc-500" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
            <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[11px] font-medium text-zinc-400">
              PDF
            </span>
            <ExternalLink size={12} className="shrink-0 text-zinc-500" aria-hidden="true" />
          </a>
        ))}
      </div>
    </div>
  );
}

interface ContactOption {
  email: string;
  name: string;
}

interface RecipientRowProps {
  label: 'To' | 'Cc' | 'Bcc';
  value: string[];
  onChange: (next: string[]) => void;
  contactOptions: ContactOption[];
  excludeEmails?: string[];
  disabled?: boolean;
  onRemove?: () => void;
}

function RecipientRow({ label, value, onChange, contactOptions, excludeEmails, disabled, onRemove }: RecipientRowProps) {
  const [input, setInput] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const dropdownAnchorRef = useRef<HTMLDivElement>(null);

  const lookup = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of contactOptions) m.set(c.email.toLowerCase(), c.name);
    return m;
  }, [contactOptions]);

  const excludeSet = useMemo(
    () => new Set((excludeEmails || []).map(e => e.toLowerCase())),
    [excludeEmails],
  );

  const normInput = input.trim().toLowerCase();
  const available = useMemo(() => {
    const selected = new Set(value.map(v => v.toLowerCase()));
    return contactOptions
      .filter(c => {
        const key = c.email.toLowerCase();
        return !selected.has(key) && !excludeSet.has(key);
      })
      .filter(c => {
        if (!normInput) return true;
        return c.name.toLowerCase().includes(normInput) || c.email.toLowerCase().includes(normInput);
      });
  }, [contactOptions, value, normInput, excludeSet]);

  const addEmail = useCallback((email: string) => {
    const clean = recipientAddress(email);
    if (!clean) return false;
    const key = clean.toLowerCase();
    if (excludeSet.has(key)) {
      setInput('');
      return false;
    }
    if (value.some(v => v.toLowerCase() === key)) {
      setInput('');
      return true;
    }
    onChange([...value, clean]);
    setInput('');
    setHighlighted(0);
    return true;
  }, [value, onChange, excludeSet]);

  const removePill = (email: string) => {
    onChange(value.filter(v => v !== email));
  };

  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === 'Tab') {
      if (showDropdown && available.length > 0 && highlighted < available.length && input) {
        e.preventDefault();
        addEmail(available[highlighted].email);
        return;
      }
      if (input.trim()) {
        e.preventDefault();
        addEmail(input);
      }
    } else if (e.key === 'Backspace' && !input && value.length > 0) {
      onChange(value.slice(0, -1));
    } else if (e.key === 'ArrowDown' && available.length > 0) {
      e.preventDefault();
      setShowDropdown(true);
      setHighlighted(h => Math.min(h + 1, available.length - 1));
    } else if (e.key === 'ArrowUp' && available.length > 0) {
      e.preventDefault();
      setHighlighted(h => Math.max(h - 1, 0));
    } else if (e.key === 'Escape') {
      setShowDropdown(false);
    }
  };

  return (
    <div className="flex items-start gap-2">
      <span className="mt-1.5 w-7 flex-shrink-0 text-[11px] font-medium text-zinc-400">{label}</span>
      <div className="flex-1 min-w-0 min-h-[30px] rounded-md border border-white/[0.08] bg-surface-raised px-1.5 py-1 flex flex-wrap items-center gap-1 focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/30 transition-colors">
        {value.map(email => {
          const name = lookup.get(email.toLowerCase());
          return (
            <span key={email} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-brand-500/15 border border-brand-500/30 text-brand-300 text-[11px] font-medium max-w-full">
              <span className="truncate">{name ? `${name} <${email}>` : email}</span>
              <button
                type="button"
                onClick={() => removePill(email)}
                className="text-brand-400 hover:text-red-500 transition-colors flex-shrink-0"
                aria-label={`Remove ${email}`}
                disabled={disabled}
              >
                <XIcon size={10} />
              </button>
            </span>
          );
        })}
        <div ref={dropdownAnchorRef} className="relative flex-1 min-w-[120px]">
          <input
            type="text"
            value={input}
            onChange={e => { setInput(e.target.value); setShowDropdown(true); setHighlighted(0); }}
            onFocus={() => setShowDropdown(true)}
            onBlur={() => setTimeout(() => setShowDropdown(false), 150)}
            onKeyDown={handleKey}
            placeholder={value.length === 0 ? 'Add recipient...' : ''}
            disabled={disabled}
            className="w-full text-xs px-1 py-0.5 bg-transparent outline-none placeholder:text-zinc-500"
          />
          <Popover
            anchorRef={dropdownAnchorRef}
            open={showDropdown && available.length > 0}
            onClose={() => setShowDropdown(false)}
            align="start"
            matchAnchorWidth
            className="bg-surface-raised border border-white/[0.08] rounded-md shadow-lg max-h-48"
          >
              {available.map((c, i) => (
                <button
                  key={c.email}
                  type="button"
                  onMouseDown={e => { e.preventDefault(); addEmail(c.email); }}
                  onMouseEnter={() => setHighlighted(i)}
                  className={`w-full text-left px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 transition-colors ${
                    i === highlighted ? 'bg-brand-500/15' : 'hover:bg-white/[0.03]'
                  }`}
                >
                  <span className="font-medium text-zinc-100 truncate">{c.name}</span>
                  <span className="text-zinc-400 truncate">{c.email}</span>
                </button>
              ))}
          </Popover>
        </div>
      </div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="h-[30px] flex items-center text-zinc-500 hover:text-red-500 transition-colors flex-shrink-0"
          aria-label={`Remove ${label} row`}
          disabled={disabled}
        >
          <XIcon size={14} />
        </button>
      )}
    </div>
  );
}

// ─── SlotEditor ──────────────────────────────────────────────────────────────

interface SlotEditorProps {
  field: SlotField;
  value: string;
  defaultValue: string;
  onChange: (v: string) => void;
  onReset: () => void;
  disabled?: boolean;
}

function SlotEditor({ field, value, defaultValue, onChange, onReset, disabled }: SlotEditorProps) {
  const dirty = defaultValue !== undefined && value !== defaultValue;
  const labelRow = (
    <div className="mb-1 flex items-center justify-between">
      <label className="text-xs font-medium text-zinc-300">
        {field.label}
      </label>
      {dirty && (
        <button
          type="button"
          onClick={onReset}
          className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-300"
          disabled={disabled}
        >
          <RotateCcw size={10} />
          Reset
        </button>
      )}
    </div>
  );

  return (
    <div>
      {labelRow}
      {field.kind === 'textarea' ? (
        <Textarea
          value={value}
          onChange={onChange}
          rows={field.rows ?? 3}
          placeholder={field.placeholder}
          disabled={disabled}
          autoResize
        />
      ) : (
        <TextInput
          value={value}
          onChange={onChange}
          placeholder={field.placeholder}
          disabled={disabled}
        />
      )}
    </div>
  );
}
