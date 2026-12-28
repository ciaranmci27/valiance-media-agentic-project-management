'use client';

import { inputValueError, type TemplateInput } from '@/lib/template-dates';
import { NumberInput } from '@/components/ui/inputs/NumberInput';

export type LeadTimeValues = Record<string, number | ''>;

/** What the fields show first: what was set before, else the template's usual time. */
export const leadTimesOf = (inputs: readonly TemplateInput[] | null | undefined, given: Readonly<Record<string, number | null>> = {}): LeadTimeValues =>
  Object.fromEntries((inputs ?? []).map((input) => [input.key, given[input.key] ?? input.default ?? '']));

/** What to send: only what differs from the usual time, so a later change to that still counts. */
export const leadTimesToSend = (inputs: readonly TemplateInput[] | null | undefined, values: LeadTimeValues): Record<string, number> =>
  Object.fromEntries((inputs ?? []).flatMap((input) => {
    const value = values[input.key];
    return value === '' || value === undefined || value === input.default ? [] : [[input.key, value]];
  }));

/** What is wrong or still missing, by key. */
export const leadTimeProblems = (inputs: readonly TemplateInput[] | null | undefined, values: LeadTimeValues): Record<string, string> =>
  Object.fromEntries((inputs ?? []).flatMap((input) => {
    const value = values[input.key] ?? '';
    const wrong = value === '' ? (input.required !== false && input.default == null ? `Set the ${input.label} time.` : null) : inputValueError(input, value);
    return wrong ? [[input.key, wrong]] : [];
  }));

const amount = (n: number, unit: string) => `${n} ${n === 1 ? unit.slice(0, -1) : unit}`;

/** A template's lead times, filled in for one use of it or for a schedule. */
export function LeadTimeFields({ inputs, values, onChange, errorOf }: {
  inputs: readonly TemplateInput[];
  values: LeadTimeValues;
  onChange: (values: LeadTimeValues) => void;
  errorOf: (key: string) => string | undefined;
}) {
  return inputs.map((input) => {
    const unit = input.unit ?? 'weeks';
    const needed = input.required !== false && input.default == null;
    return (
      <NumberInput key={input.key} label={`${input.label}${needed ? ' *' : ''}`} value={values[input.key] ?? ''} onChange={(value) => onChange({ ...values, [input.key]: value })}
        precision={unit === 'weeks' ? 2 : 0} showButtons={false} suffix={unit} error={errorOf(input.key)}
        description={input.default != null ? `Usually ${amount(input.default, unit)}. Blank uses that.` : needed ? undefined : 'Blank counts as none.'} />
    );
  });
}
