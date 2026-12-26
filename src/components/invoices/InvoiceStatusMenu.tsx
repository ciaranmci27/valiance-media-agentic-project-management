'use client';

import { Check, ChevronDown } from 'lucide-react';
import { Pill, sentenceCase } from '@/components/ui/Pill';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import type { ProjectInvoice } from '@/lib/types';
import { STATUS_TONES } from './format';
import { STATUS_CHOICES, type StatusChoice } from './invoice-rules';

const HINTS: Record<StatusChoice, string> = {
  draft: 'Not with the client yet',
  sent: 'The client has it. Turns overdue by itself',
  paid: 'Asks what was received',
  cancelled: 'Leaves every total',
};

/** An invoice's status: a plain label, or for someone who may change it, a menu that names each move. */
export function InvoiceStatusMenu({ invoice, canChange, onChoose }: {
  invoice: ProjectInvoice;
  canChange: boolean;
  onChoose: (choice: StatusChoice) => void;
}) {
  const { status } = invoice;
  const label = sentenceCase(status);
  if (!canChange) return <Pill tone={STATUS_TONES[status]}>{label}</Pill>;
  const current = status === 'overdue' ? 'sent' : status;
  return (
    <RowActionsMenu
      align="start"
      label={`Status of ${invoice.invoice_number}, ${label}`}
      triggerClassName="-m-1.5 inline-flex"
      icon={
        <Pill tone={STATUS_TONES[status]}>
          <span className="inline-flex items-center gap-0.5">{label}<ChevronDown size={11} aria-hidden="true" /></span>
        </Pill>
      }
      actions={STATUS_CHOICES.map((choice) => ({
        label: sentenceCase(choice),
        description: choice === current && status === 'overdue' ? 'Past its due date' : HINTS[choice],
        icon: choice === current ? <Check size={14} className="text-brand-300" aria-label="Current" /> : <span className="w-3.5" />,
        onClick: () => onChoose(choice),
      }))}
    />
  );
}
