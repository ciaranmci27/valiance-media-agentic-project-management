'use client';

import { useMemo } from 'react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { hasPermission } from '@/lib/access-control';
import { useBrand } from '@/lib/brand/context';
import { buildInvoiceData, showTaskLinesFor } from '@/lib/invoice-pdf/buildInvoiceData';
import { InvoicePdfIntegrityError } from '@/lib/invoice-pdf/resolveInvoicePdfBilling';
import { DEFAULT_INVOICE_PDF_OPTIONS, type InvoicePdfOptions } from '@/lib/invoice-pdf/types';
import { InvoicePreviewModalView } from '@/components/invoice-pdf/InvoicePreviewModalView';

interface InvoicePreviewModalProps {
  invoiceId: string | null;
  onClose: () => void;
}

export function InvoicePreviewModal({ invoiceId, onClose }: InvoicePreviewModalProps) {
  const {
    projectInvoices, getProject, getPrimaryClient, getContact, getPortalSettings,
    businessSettings, updateProject, team, getTimeEntriesByProject, tasks,
  } = useApp();
  const brand = useBrand();
  const { teamMemberId, access } = useAuth();
  const currentMember = team.find(m => m.id === teamMemberId);
  const senderName = currentMember?.name ?? '';

  const invoice = invoiceId ? projectInvoices.find(i => i.id === invoiceId) : null;
  const project = invoice ? getProject(invoice.project_id) : undefined;
  // Stable identity so the pdfData useMemo doesn't refire on every parent
  // render. getTimeEntriesByProject returns a fresh array each call.
  const timeEntries = useMemo(
    () => (invoice ? getTimeEntriesByProject(invoice.project_id) : []),
    [invoice, getTimeEntriesByProject],
  );
  const projectInvoiceRows = useMemo(
    () => (invoice ? projectInvoices.filter(i => i.project_id === invoice.project_id) : []),
    [invoice, projectInvoices],
  );

  // Toggles live on the project so each client/project can have its own
  // invoice presentation. Falls back to defaults for projects predating the
  // column or for missing keys.
  const stored = useMemo<InvoicePdfOptions>(() => ({
    ...DEFAULT_INVOICE_PDF_OPTIONS,
    ...(project?.invoice_pdf_options ?? {}),
  }), [project?.invoice_pdf_options]);
  // Work by task, left unset on the project, follows each invoice: on for
  // invoices made since it existed, off for older ones (as they looked).
  const invoiceDefaults = useMemo<InvoicePdfOptions>(() => ({
    ...DEFAULT_INVOICE_PDF_OPTIONS,
    showTaskLines: invoice ? showTaskLinesFor(invoice) : false,
  }), [invoice]);
  const options = useMemo<InvoicePdfOptions>(() => ({
    ...stored,
    showTaskLines: invoice ? showTaskLinesFor(invoice, stored) : false,
  }), [stored, invoice]);

  const toggleOption = (key: keyof InvoicePdfOptions) => {
    if (!project) return;
    updateProject(project.id, {
      invoice_pdf_options: { ...stored, [key]: !options[key] },
    });
  };

  const resetOptions = () => {
    if (!project) return;
    updateProject(project.id, {
      invoice_pdf_options: { ...DEFAULT_INVOICE_PDF_OPTIONS },
    });
  };

  const primaryClientLink = invoice ? getPrimaryClient(invoice.project_id) : undefined;
  const primaryContact = primaryClientLink ? getContact(primaryClientLink.contact_id) : undefined;
  const portalSettings = invoice ? getPortalSettings(invoice.project_id) : undefined;
  const portalUrl = portalSettings?.enabled && portalSettings.token && invoice && typeof window !== 'undefined'
    ? `${window.location.origin}/portal/${portalSettings.token}?invoice=${encodeURIComponent(invoice.invoice_number)}`
    : null;

  const pdfResult = useMemo(() => {
    if (!invoice) return { data: null, error: null };
    try {
      return {
        data: buildInvoiceData({
          invoice,
          project,
          primaryContact,
          businessSettings,
          senderName,
          options,
          brand,
          portalUrl,
          timeEntries,
          projectInvoices: projectInvoiceRows,
          team,
          tasks,
        }),
        error: null,
      };
    } catch (error) {
      return {
        data: null,
        error: error instanceof InvoicePdfIntegrityError
          ? error.message
          : 'The PDF could not be verified against the invoice billing data.',
      };
    }
  }, [invoice, project, primaryContact, businessSettings, senderName, options, brand, portalUrl, timeEntries, projectInvoiceRows, team, tasks]);
  const pdfData = pdfResult.data;

  const clientLabel = pdfData?.billTo.company || pdfData?.billTo.name || 'Client';

  return (
    <InvoicePreviewModalView
      isOpen={!!invoiceId}
      onClose={onClose}
      pdfData={pdfData}
      integrityError={pdfResult.error}
      invoiceNumber={invoice?.invoice_number ?? ''}
      clientLabel={clientLabel}
      invoiceDate={invoice?.date ?? ''}
      // Saved on the project's billing, so only someone who may change it gets the panel.
      customizer={hasPermission(access, 'billing.manage') ? { options, defaults: invoiceDefaults, toggleOption, resetOptions } : undefined}
    />
  );
}
