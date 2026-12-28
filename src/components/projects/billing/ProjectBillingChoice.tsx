'use client';

import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select } from '@/components/ui/inputs/Select';
import { moneyAffix } from '@/lib/format';
import type { BillingStart } from '@/lib/project-form';
import { useMoney } from '@/lib/region/context';
import { createClient } from '@/lib/supabase/client';
import { saveProjectRetainer } from '@/lib/supabase/queries';

const CHOICES: Array<{ value: BillingStart; label: string; amount: string; help: string }> = [
  { value: 'none', label: 'Not billed', amount: '', help: 'Time on it is non-billable. You can change this later.' },
  { value: 'hourly', label: 'By the hour', amount: 'Client rate per hour', help: 'You add tracked hours to invoices. Drafts can be set to happen on their own later.' },
  { value: 'fee', label: 'A regular fee', amount: 'Monthly fee', help: 'An invoice is drafted every month. You send it.' },
  { value: 'fixed', label: 'A fixed price', amount: 'Price before tax', help: 'You make the invoices. The Billing tab shows what is left.' },
];

/** How a new project bills, in one line: the choice, and its rate or amount beside it. */
export function ProjectBillingChoice({ value, amount, onChange, hoursAllowed, feeAllowed, error, disabled, compact = false }: {
  value: BillingStart;
  amount: number | '';
  onChange: (patch: { billing?: BillingStart; billingAmount?: number | '' }) => void;
  /** The Time module is on. */
  hoursAllowed: boolean;
  /** This person may add retainers. */
  feeAllowed: boolean;
  error?: string;
  disabled?: boolean;
  /** In a list of projects: no explanation under the field. */
  compact?: boolean;
}) {
  const money = useMoney();
  const affix = moneyAffix({ currency: money.currency, locale: money.locale });
  const choice = CHOICES.find((option) => option.value === value)!;
  const per = value === 'hourly' ? '/hr' : '';
  return (
    <div className={`grid items-start gap-4 ${value === 'none' ? '' : 'grid-cols-2'} ${compact ? '' : 'sm:grid-cols-2'}`}>
      <Select
        label="Billing"
        value={value}
        onChange={(next) => onChange({ billing: next as BillingStart, billingAmount: '' })}
        options={CHOICES.filter((option) => (option.value !== 'hourly' || hoursAllowed) && (option.value !== 'fee' || feeAllowed))
          .map((option) => ({ value: option.value, label: option.label }))}
        helperText={compact ? undefined : choice.help}
        disabled={disabled}
      />
      {value !== 'none' && (
        <NumberInput
          label={choice.amount}
          value={amount}
          onChange={(billingAmount) => onChange({ billingAmount })}
          min={0}
          step={value === 'hourly' ? 5 : 100}
          precision={2}
          prefix={affix.position === 'prefix' ? affix.symbol : undefined}
          suffix={affix.position === 'suffix' ? `${affix.symbol}${per}` : per || undefined}
          error={error}
          disabled={disabled}
        />
      )}
    </div>
  );
}

/** The regular fee of a project that was just created. Never starts in the past, so no old month is drafted. */
export function addMonthlyFee(projectId: string, amount: number, startDate: string, today: string) {
  return saveProjectRetainer(createClient(), null, {
    project_id: projectId,
    name: 'Monthly fee',
    billing_timing: 'advance',
    start_date: startDate > today ? startDate : today,
    end_date: null,
    lead_days: 1,
    amount,
  });
}
