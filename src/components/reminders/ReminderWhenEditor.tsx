'use client';

import { useState } from 'react';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { Button } from '@/components/ui/Button';
import { toTimeInput } from '@/lib/reminders';

interface ReminderWhenEditorProps {
  remindOn: string | null;
  remindAt: string | null;
  onSave: (when: { remind_on: string | null; remind_at: string | null }) => void;
  onCancel: () => void;
}

/**
 * Change a reminder's date and time. The fields wrap when space runs out. The
 * two buttons stay together: on a narrow panel the buttons drop below as a
 * pair instead of Cancel wrapping on its own.
 */
export function ReminderWhenEditor({ remindOn, remindAt, onSave, onCancel }: ReminderWhenEditorProps) {
  const [date, setDate] = useState(remindOn ?? '');
  const [time, setTime] = useState(toTimeInput(remindAt));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ remind_on: date || null, remind_at: date && time ? `${time}:00` : null });
      }}
      className="mt-1.5 flex flex-wrap items-center gap-1.5"
    >
      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
        <DateInput
          value={date}
          onChange={(v) => { setDate(v); if (!v) setTime(''); }}
          placeholder="No date"
          ariaLabel="Reminder date"
          clearable
          className="w-44"
        />
        {date && (
          <TimeInput value={time} onChange={setTime} placeholder="Any time" minuteStep={15} className="w-32" />
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <Button type="submit">Save</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
