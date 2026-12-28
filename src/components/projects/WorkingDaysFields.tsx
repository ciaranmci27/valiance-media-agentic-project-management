'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Select } from '@/components/ui/inputs/Select';
import { useRegion } from '@/lib/region/context';
import { WEEKDAY_NAMES } from '@/lib/schedules';
import { isApiDate } from '@/lib/schemas/shared';
import { DAY_OFF_LABEL } from '@/lib/template-ui';
import type { DayOff } from '@/lib/template-dates';
import { formatCalendarDay } from '@/lib/time-format';
import { HOLIDAYS_MAX } from '@/lib/working-days';

export interface DaysDraft { weekdays: number[]; holidays: string[]; day_off?: DayOff | null }

/** Working weekdays, where a date on a day off goes, and the holidays: the workspace's in Settings, or a project's own. */
export function WorkingDaysFields({ value, onChange, disabled, unset }: {
  value: DaysDraft;
  onChange: (patch: Partial<DaysDraft>) => void;
  disabled?: boolean;
  /** What leaving the day-off setting unset means here. */
  unset: { label: string; detail: string };
}) {
  const { weekStart } = useRegion();
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const [error, setError] = useState('');
  return (
    <div className="grid gap-6 @2xl:grid-cols-2 @2xl:gap-8">
      <div className="space-y-6">
        <fieldset className="space-y-3" disabled={disabled}>
          <legend className="text-sm font-medium text-zinc-200">Working days</legend>
          <div className="grid grid-cols-2 gap-3">
            {WEEKDAY_NAMES.map((_, i) => {
              const day = (weekStart + i) % 7;
              return <Checkbox key={day} label={WEEKDAY_NAMES[day]} checked={value.weekdays.includes(day)}
                onChange={checked => onChange({ weekdays: checked ? [...value.weekdays, day].sort() : value.weekdays.filter(d => d !== day) })} />;
            })}
          </div>
          {!value.weekdays.length && <p role="alert" className="text-xs text-red-300">Choose at least one working day.</p>}
        </fieldset>
        <Select label="When a date lands on a day off" visibleLabel="When a date lands on a day off" value={value.day_off ?? ''} disabled={disabled}
          onChange={next => onChange({ day_off: (next || null) as DayOff | null })}
          options={[{ value: '', ...unset }, ...(['next', 'previous', 'keep'] as const).map(option => ({ value: option, label: DAY_OFF_LABEL[option] }))]}
          description="For dates a template works out. A template can choose its own." />
      </div>
      <div className="space-y-2">
        <DateInput label="Holidays" placeholder="Add a day off" value="" disabled={disabled || value.holidays.length >= HOLIDAYS_MAX} error={error || undefined}
          description="Handoffs and task durations skip these dates."
          onChange={date => {
            if (!isApiDate(date)) return;
            if (value.holidays.includes(date)) { setError('That holiday is already on the calendar.'); return; }
            setError('');
            onChange({ holidays: [...value.holidays, date].sort() });
            setShown(Math.max(shown, value.holidays.length + 1));
          }} />
        <ul className="divide-y divide-white/[0.06]" aria-label="Holidays">
          {value.holidays.slice(0, shown).map(date => (
            <li key={date} className="flex items-center justify-between gap-2 py-1 text-sm text-zinc-200">
              {formatCalendarDay(date, { weekday: true })}
              <IconButton disabled={disabled} icon={<X />} label={'Remove ' + formatCalendarDay(date)} onClick={() => { setError(''); onChange({ holidays: value.holidays.filter(d => d !== date) }); }} />
            </li>
          ))}
        </ul>
        <ShowMore shown={shown} total={value.holidays.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="holidays" />
      </div>
    </div>
  );
}
