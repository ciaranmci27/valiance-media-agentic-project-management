'use client';

import { useState } from 'react';
import Modal, { ModalAdvanced } from '@/components/ui/Modal';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { INVOICE_PAYMENT_METHODS, type InvoicePaymentMethod } from '@/lib/types';
import { moneyAffix } from '@/lib/format';
import { useMoney } from '@/lib/region/context';
import { METHOD_LABELS } from './format';

export interface NewPayment {
  amount: number;
  paid_date: string;
  method: InvoicePaymentMethod | null;
  reference: string | null;
}

/**
 * What was received for an invoice: the one way it becomes paid, from its
 * status or from its payments. Starts on the whole amount left, today.
 */
export function RecordPaymentDialog({ invoiceNumber, left, currency, today, onClose, onSubmit }: {
  invoiceNumber: string;
  /** What is still to pay. */
  left: number;
  /** The invoice's currency; left out, the workspace's. */
  currency?: string;
  today: string;
  onClose: () => void;
  onSubmit: (payment: NewPayment) => Promise<boolean>;
}) {
  const money = useMoney();
  const affix = moneyAffix({ currency: currency || money.currency, locale: money.locale });
  const [amount, setAmount] = useState<number | ''>(left);
  const [paidDate, setPaidDate] = useState(today);
  const [method, setMethod] = useState<InvoicePaymentMethod | ''>('');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);

  const cents = (value: number) => Math.round(value * 100);
  const amountError = amount === ''
    ? undefined
    : amount <= 0
      ? `Enter more than ${money(0, currency)}`
      : cents(amount) > cents(left)
        ? `At most the ${money.exact(left, currency)} left to pay`
        : undefined;
  const partial = amount !== '' && !amountError && cents(amount) < cents(left);
  const canSave = amount !== '' && !amountError && Boolean(paidDate) && !saving;

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    const saved = await onSubmit({
      amount: cents(amount) / 100,
      paid_date: paidDate,
      method: method || null,
      reference: reference.trim() || null,
    });
    if (!saved) setSaving(false);
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      preventDismiss={saving}
      title="Record payment"
      size="sm"
      primaryAction={{ label: saving ? 'Recording' : 'Record payment', form: 'record-payment-form', disabled: !canSave, busy: saving }}
    >
      <form
        id="record-payment-form"
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <NumberInput
          label="Amount"
          value={amount}
          onChange={setAmount}
          min={0.01}
          max={left}
          step={0.01}
          precision={2}
          prefix={affix.position === 'prefix' ? affix.symbol : undefined}
          suffix={affix.position === 'suffix' ? affix.symbol : undefined}
          error={amountError}
          description={partial
            ? `${invoiceNumber} stays unpaid with ${money.exact(left - amount, currency)} left`
            : `${invoiceNumber}, ${money.exact(left, currency)} left to pay`}
          required
          autoFocus
        />
        <DateInput label="Paid on" value={paidDate} onChange={setPaidDate} maxDate={today} required />
        <Select
          label="Method"
          value={method}
          onChange={(value) => setMethod(value as InvoicePaymentMethod | '')}
          options={[
            { value: '', label: 'Not recorded' },
            ...INVOICE_PAYMENT_METHODS.map((value) => ({ value, label: METHOD_LABELS[value] })),
          ]}
        />
        <ModalAdvanced defaultOpen={false}>
          <TextInput
            label="Reference"
            value={reference}
            onChange={setReference}
            placeholder="Check number or bank reference"
            maxLength={200}
          />
        </ModalAdvanced>
      </form>
    </Modal>
  );
}
