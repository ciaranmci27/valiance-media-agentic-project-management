'use client';

import type { ReactNode } from 'react';
import { ModalAdvanced } from '@/components/ui/Modal';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select } from '@/components/ui/inputs/Select';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { moneyAffix } from '@/lib/format';
import type { HoursCapMode, HoursTrigger } from '@/lib/types';
import { ordinal, type PlanDraft } from './billing-setup';

const TRIGGERS: Array<{ value: HoursTrigger; label: string; help: string }> = [
  { value: 'manual', label: 'By hand', help: 'You add hours to an invoice yourself.' },
  { value: 'days_of_month', label: 'On set days', help: 'Holds approved hours up to the day before.' },
  { value: 'every_weeks', label: 'Every few weeks', help: 'Holds approved hours up to the day before.' },
  { value: 'reaches_amount', label: 'At a set amount', help: 'Checked every hour. Holds all unbilled hours.' },
  { value: 'fixed_blocks', label: 'In fixed blocks', help: 'Exactly this amount. The rest rolls over.' },
];

const DAY_OPTIONS = [
  ...Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: ordinal(i + 1) })),
  { value: '31', label: 'Last day' },
];

/** When tracked hours are drafted. The window holds the values and saves them. */
export function HoursPlanFields({ plan, onChange, hasFee, today, currency, error, disabled, rateSchedule }: {
  plan: PlanDraft;
  onChange: (patch: Partial<PlanDraft>) => void;
  /** A retainer bills too: the two can share an invoice. */
  hasFee: boolean;
  today: string;
  currency?: string;
  error?: string;
  disabled: boolean;
  /** What the client pays per hour by date, with the other things set once. */
  rateSchedule?: ReactNode;
}) {
  const trigger = plan.hours_trigger;
  const scheduled = trigger === 'days_of_month' || trigger === 'every_weeks';
  const amountTrigger = trigger === 'reaches_amount' || trigger === 'fixed_blocks';
  const affix = moneyAffix({ currency });
  const money = affix.position === 'prefix' ? { prefix: affix.symbol } : { suffix: affix.symbol };
  // Open while it holds something other than the usual, so nothing set there is out of sight.
  const unusual = plan.cap_mode !== 'none' || (scheduled && plan.min_amount > 0) || plan.paused || Boolean(plan.ends_on);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <Select
          label="When drafts are made"
          value={trigger}
          onChange={(value) => onChange({ hours_trigger: value as HoursTrigger })}
          options={TRIGGERS.map(({ value, label }) => ({ value, label }))}
          helperText={TRIGGERS.find((option) => option.value === trigger)?.help}
          disabled={disabled}
        />
        {trigger === 'days_of_month' && (
          <MultiSelect
            label="Days of the month"
            description="Up to four."
            options={DAY_OPTIONS}
            value={plan.days_of_month.map(String)}
            onChange={(values) => onChange({ days_of_month: values.map(Number).sort((a, b) => a - b) })}
            maxSelections={4}
            disabled={disabled}
          />
        )}
        {trigger === 'every_weeks' && (
          <div className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-[5.75rem_minmax(0,1fr)] sm:gap-3">
            <NumberInput
              label="Weeks apart"
              value={plan.every_weeks}
              min={1}
              max={12}
              precision={0}
              onChange={(value) => onChange({ every_weeks: value === '' ? 1 : Math.min(12, Math.max(1, value)) })}
              disabled={disabled}
            />
            <DateInput
              label="First draft"
              value={plan.weeks_anchor ?? ''}
              minDate={today}
              onChange={(value) => onChange({ weeks_anchor: value || null })}
              disabled={disabled}
            />
          </div>
        )}
        {amountTrigger && (
          <NumberInput
            label={trigger === 'fixed_blocks' ? 'Block size' : 'Amount'}
            {...money}
            value={plan.trigger_amount ?? ''}
            min={1}
            step={100}
            precision={2}
            onChange={(value) => onChange({ trigger_amount: value === '' ? null : value })}
            disabled={disabled}
          />
        )}
      </div>
      {error && <p role="alert" className="text-xs text-input-error">{error}</p>}

      {(trigger !== 'manual' || rateSchedule) && (
        <ModalAdvanced label="More options" defaultOpen={trigger !== 'manual' && unusual}>
          {trigger !== 'manual' && (<>
          <div className={`grid grid-cols-1 items-start gap-4 ${scheduled && plan.cap_mode === 'none' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
            {trigger !== 'fixed_blocks' && (
              <Select
                label="Each draft holds"
                value={plan.cap_mode}
                onChange={(value) => onChange({ cap_mode: value as HoursCapMode })}
                options={[
                  { value: 'none', label: 'All unbilled hours' },
                  { value: 'amount', label: 'Up to an amount' },
                  { value: 'hours', label: 'Up to an hours limit' },
                ]}
                disabled={disabled}
              />
            )}
            {trigger !== 'fixed_blocks' && plan.cap_mode !== 'none' && (
              <NumberInput
                label={plan.cap_mode === 'amount' ? 'Limit' : 'Hours limit'}
                description="The rest waits for the next draft."
                {...(plan.cap_mode === 'amount' ? money : { suffix: 'h' })}
                value={plan.cap_value ?? ''}
                min={0.25}
                step={plan.cap_mode === 'amount' ? 100 : 1}
                precision={2}
                onChange={(value) => onChange({ cap_value: value === '' ? null : value })}
                disabled={disabled}
              />
            )}
            {scheduled && (
              <NumberInput
                label="Skip a draft under"
                description="Smaller amounts wait."
                {...money}
                value={plan.min_amount}
                min={0}
                step={50}
                precision={2}
                onChange={(value) => onChange({ min_amount: value === '' ? 0 : value })}
                disabled={disabled}
              />
            )}
            <DateInput
              label="Stop drafting after"
              value={plan.ends_on ?? ''}
              minDate={today}
              clearable
              onChange={(value) => onChange({ ends_on: value || null })}
              disabled={disabled}
            />
          </div>
          {scheduled && hasFee && (
            <Toggle
              checked={plan.combine_with_retainer}
              onChange={(combine_with_retainer) => onChange({ combine_with_retainer })}
              label="Put hours on the regular fee's invoice"
              description="When both land on the same day. Off, that day makes two invoices."
              disabled={disabled}
            />
          )}
          <Toggle
            checked={plan.paused}
            onChange={(paused) => onChange({ paused })}
            label="Pause drafts of tracked hours"
            description="Hours keep adding up and are billed after you resume."
            disabled={disabled}
          />
          </>)}
          {rateSchedule && (
            <div role="group" aria-label="Rate schedule" className={trigger !== 'manual' ? 'border-t border-white/[0.06] pt-4' : ''}>
              <h4 className="mb-3 text-sm font-medium text-input-text">Rate schedule</h4>
              {rateSchedule}
            </div>
          )}
        </ModalAdvanced>
      )}
    </div>
  );
}
