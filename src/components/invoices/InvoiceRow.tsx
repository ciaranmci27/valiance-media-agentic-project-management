'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { CheckCheck, ChevronDown, CircleDollarSign, Copy, Edit2, Eye, FileDown, Repeat, Send, Trash2 } from 'lucide-react';
import { useAskAboutProject } from '@/components/chat/useAskAi';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Tooltip } from '@/components/ui/Tooltip';
import { useDemo } from '@/lib/demo-context';
import { invoicePaidTotal, invoiceTaxAmount, invoiceTaxRate, invoiceTotal, isPartiallyPaid } from '@/lib/invoice-payments';
import { ensureLineItems } from '@/lib/invoice-utils';
import { useRead } from '@/lib/query-cache';
import { projectBillingRunsRead, projectPaymentsRead } from '@/lib/reads';
import { storedFileHref } from '@/lib/storage/stored-file-url';
import type { InvoicePayment, Project, ProjectInvoice } from '@/lib/types';
import { fmtDate, fmtServicePeriod, invoiceMoney } from './format';
import { InvoicePayments } from './InvoicePayments';
import { isOpenInvoice, sendAction, type InvoiceNames, type StatusChoice } from './invoice-rules';
import { InvoiceStatusMenu } from './InvoiceStatusMenu';

/** What the person may do with invoices, worked out once by the list. */
export interface InvoiceRights {
  read: boolean;
  manage: boolean;
  recordPayments: boolean;
  email: boolean;
}

export interface InvoiceRowActions {
  preview: (invoice: ProjectInvoice) => void;
  send: (invoice: ProjectInvoice) => void;
  edit: (invoice: ProjectInvoice) => void;
  duplicate: (invoice: ProjectInvoice) => void;
  trash: (invoice: ProjectInvoice) => void;
  chooseStatus: (invoice: ProjectInvoice, choice: StatusChoice) => void;
  recordPayment: (invoice: ProjectInvoice) => void;
  removePayment: (invoice: ProjectInvoice, payment: InvoicePayment) => Promise<void>;
}

/** Shared by the header and every row; the list goes columnar once its own box is wide enough. */
export const INVOICE_COLS = {
  project: '@3xl:grid-cols-[88px_minmax(0,1fr)_84px_84px_84px_112px_144px]',
  all: '@3xl:grid-cols-[88px_minmax(0,1fr)_minmax(0,1.4fr)_84px_84px_112px_144px]',
};

/** One invoice, with its details under it: the same row in a project and in Finances. */
export function InvoiceRow({ invoice, project, names, rights, actions, expanded, onToggle }: {
  invoice: ProjectInvoice;
  project: Project | undefined;
  /** Its client and project, in a list of every project. */
  names?: InvoiceNames;
  rights: InvoiceRights;
  actions: InvoiceRowActions;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { isDemoMode } = useDemo();
  const ask = useAskAboutProject(project, true);
  const taxRate = invoiceTaxRate(invoice, project?.tax_rate);
  const total = invoiceTotal(invoice, taxRate);
  const items = ensureLineItems(invoice);
  const autoDraft = Boolean(invoice.auto_generated) && invoice.status === 'draft';
  // Hours an automatic draft left out. One read per project, and across every project only for an open row.
  const runs = useRead(autoDraft && rights.read && !isDemoMode && (!names || expanded) ? projectBillingRunsRead(invoice.project_id) : null);
  const leftOut = runs.data?.find((run) => run.invoice_id === invoice.id)?.pending_hours ?? 0;
  const isDraft = sendAction(invoice) === 'send';

  const badges = (
    <>
      {isPartiallyPaid(invoice, taxRate) && (
        <span className="text-xs tabular-nums text-zinc-400">
          {invoiceMoney(invoicePaidTotal(invoice), invoice.currency)} of {invoiceMoney(total, invoice.currency)} paid
        </span>
      )}
      {autoDraft && (
        <Tooltip content={leftOut > 0
          ? `Drafted automatically. ${leftOut.toFixed(2)} h waiting for approval go on the next draft.`
          : 'Drafted automatically from this project’s billing'}>
          <span><Pill icon={<Repeat />}>Auto draft{leftOut > 0 ? `, ${leftOut.toFixed(1)} h waiting` : ''}</Pill></span>
        </Tooltip>
      )}
      <span className="text-xs text-zinc-400">
        {items.length > 1 ? `${items.length} items` : { hourly: 'Hours', fixed: 'Fixed', recurring: 'Recurring', reimbursement: 'Reimbursement' }[items[0].item_type]}
      </span>
    </>
  );

  const menu: RowAction[] = [
    { label: 'Preview PDF', icon: <Eye size={14} />, onClick: () => actions.preview(invoice) },
    ...ask(invoice.invoice_number),
    ...(rights.email && !isDraft ? [{ label: 'Email to client', icon: <Send size={14} />, onClick: () => actions.send(invoice) }] : []),
    ...(rights.manage && isDraft ? [{
      label: 'Mark as sent', icon: <CheckCheck size={14} />, description: 'It reached the client another way', onClick: () => actions.chooseStatus(invoice, 'sent'),
    }] : []),
    ...(rights.recordPayments && isOpenInvoice(invoice) ? [{ label: 'Record payment', icon: <CircleDollarSign size={14} />, onClick: () => actions.recordPayment(invoice) }] : []),
    ...(rights.manage ? [
      { label: 'Edit', icon: <Edit2 size={14} />, onClick: () => actions.edit(invoice), divider: true },
      { label: 'Duplicate', icon: <Copy size={14} />, onClick: () => actions.duplicate(invoice) },
      { label: 'Move to Trash', icon: <Trash2 size={14} />, onClick: () => actions.trash(invoice), variant: 'danger' as const, divider: true },
    ] : []),
  ];

  // A click on a control is that control's own, never the row's.
  const own = { onClick: (e: React.MouseEvent) => e.stopPropagation() };
  const status = <span {...own}><InvoiceStatusMenu invoice={invoice} canChange={rights.manage} onChoose={(choice) => actions.chooseStatus(invoice, choice)} /></span>;
  const controls = (
    <div className="flex items-center justify-end gap-0.5" {...own}>
      {rights.email && isDraft && (
        <Button size="sm" variant="secondary" className="mr-1" aria-label={`Send ${invoice.invoice_number}`} onClick={() => actions.send(invoice)}>Send</Button>
      )}
      <RowActionsMenu label={`Actions for ${invoice.invoice_number}`} actions={menu} />
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Hide' : 'Show'} details for ${invoice.invoice_number}`}
        className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <ChevronDown size={16} className={`transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
    </div>
  );
  const none = <span className="text-zinc-500">-</span>;
  const who = names && (
    <div className="min-w-0">
      <p className="truncate text-sm text-zinc-200">{names.client || names.project}</p>
      {names.client && (
        <Link {...own} href={`/projects/${invoice.project_id}?tab=billing`} className="block w-fit max-w-full truncate rounded text-xs text-zinc-400 hover:text-white hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          {names.project}
        </Link>
      )}
    </div>
  );
  const due = invoice.due_date ? fmtDate(invoice.due_date) : null;
  const dueClass = invoice.status === 'overdue' ? 'text-red-300' : 'text-zinc-400';

  return (
    <li className={expanded ? 'bg-white/[0.015]' : ''} data-invoice={invoice.id}>
      {/* The whole row opens the details for the mouse; the chevron is the keyboard control. */}
      <div onClick={onToggle} className="cursor-pointer transition-colors hover:bg-white/[0.02]">
        <div className={`hidden items-center gap-3 px-5 py-3 @3xl:grid ${names ? INVOICE_COLS.all : INVOICE_COLS.project}`}>
          <div>{status}</div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">{invoice.invoice_number}</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">{badges}</div>
          </div>
          {who}
          <span className="text-sm tabular-nums text-zinc-400">{fmtDate(invoice.date)}</span>
          <span className={`text-sm tabular-nums ${dueClass}`}>{due ?? none}</span>
          {!names && <span className="text-sm tabular-nums text-zinc-400">{invoice.paid_date ? fmtDate(invoice.paid_date) : none}</span>}
          <span className="text-right text-sm font-semibold tabular-nums text-white">{invoiceMoney(total, invoice.currency)}</span>
          {controls}
        </div>
        <div className="space-y-1.5 px-4 py-3 @3xl:hidden">
          <div className="flex items-center gap-2">
            <span className="min-w-0 truncate text-sm font-semibold text-white">{invoice.invoice_number}</span>
            {status}
            <span className="ml-auto text-sm font-semibold tabular-nums text-white">{invoiceMoney(total, invoice.currency)}</span>
          </div>
          {who}
          <div className="flex items-end justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
              <span>Issued {fmtDate(invoice.date)}</span>
              {due && <span className={dueClass}>Due {due}</span>}
              {invoice.paid_date && <span>Paid {fmtDate(invoice.paid_date)}</span>}
              {badges}
            </div>
            {controls}
          </div>
        </div>
      </div>
      {expanded && (
        <InvoiceDetails invoice={invoice} taxRate={taxRate} total={total} rights={rights} actions={actions} />
      )}
    </li>
  );
}

function InvoiceDetails({ invoice, taxRate, total, rights, actions }: {
  invoice: ProjectInvoice;
  taxRate: number | null;
  total: number;
  rights: InvoiceRights;
  actions: InvoiceRowActions;
}) {
  const { isDemoMode } = useDemo();
  const items = ensureLineItems(invoice);
  const tax = invoiceTaxAmount(invoice, taxRate);
  const payments = invoice.payments ?? [];
  const fromApi = payments.some((payment) => payment.recorded_via === 'api');
  const keys = useRead(fromApi && rights.read && !isDemoMode ? projectPaymentsRead(invoice.project_id) : null);
  const keyNames = useMemo(() => new Map((keys.data ?? []).map((row) => [row.id, row.api_key_name ?? null] as const)), [keys.data]);
  const beside = payments.length > 0 || (rights.recordPayments && isOpenInvoice(invoice)) || invoice.description || invoice.file_url;

  return (
    <div className={`grid grid-cols-1 gap-6 border-t border-white/[0.05] bg-white/[0.02] px-4 pt-4 pb-5 @3xl:px-5 ${beside ? '@3xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : ''}`}>
      <div className="min-w-0">
        <h4 className="mb-1.5 flex min-h-7 items-center text-[11px] font-semibold text-zinc-400">{items.length > 1 ? 'Line items' : 'Line item'}</h4>
        <ul className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06]">
          {items.map((line) => {
            const period = fmtServicePeriod(line.service_start_date, line.service_end_date);
            const kind = line.amount < 0 ? 'Discount' : { hourly: 'Hours', fixed: 'Fixed', recurring: 'Recurring', reimbursement: 'Reimbursement' }[line.item_type];
            return (
              <li key={line.id} className="flex items-start justify-between gap-4 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm text-zinc-200 wrap-anywhere">{line.description || kind}</p>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    {[line.description && kind, line.item_type === 'recurring' && line.recurrence_frequency, period].filter(Boolean).join(', ')}
                  </p>
                </div>
                <span className="shrink-0 text-sm font-medium tabular-nums text-white">{invoiceMoney(line.amount, invoice.currency)}</span>
              </li>
            );
          })}
          {tax !== 0 && (
            <li className="flex items-center justify-between gap-4 px-3 py-2.5 text-sm">
              <span className="text-zinc-400">Tax {taxRate}%</span>
              <span className="tabular-nums text-zinc-200">{invoiceMoney(tax, invoice.currency)}</span>
            </li>
          )}
          {(items.length > 1 || tax !== 0) && (
            <li className="flex items-center justify-between gap-4 px-3 py-2.5 text-sm font-semibold">
              <span className="text-zinc-300">Total</span>
              <span className="tabular-nums text-white">{invoiceMoney(total, invoice.currency)}</span>
            </li>
          )}
        </ul>
      </div>
      {beside && (
        <div className="min-w-0 space-y-4">
          <InvoicePayments
            invoice={invoice}
            taxRate={taxRate}
            keyNames={keyNames}
            canRecord={rights.recordPayments}
            onRecord={() => actions.recordPayment(invoice)}
            onRemove={(payment) => actions.removePayment(invoice, payment)}
          />
          {invoice.description && (
            <div>
              <h4 className="mb-1 text-[11px] font-semibold text-zinc-400">Notes</h4>
              <p className="text-sm whitespace-pre-wrap text-zinc-300 wrap-anywhere">{invoice.description}</p>
            </div>
          )}
          {invoice.file_url && (
            <div>
              <h4 className="mb-1 text-[11px] font-semibold text-zinc-400">Attachment</h4>
              <a
                href={storedFileHref(invoice.file_url)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center gap-1.5 rounded text-sm text-brand-300 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <FileDown size={14} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{invoice.file_name || 'Download'}</span>
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
