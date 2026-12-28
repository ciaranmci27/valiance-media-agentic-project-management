'use client';

import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { useApp } from '@/lib/store';
import { applyTimerAction, getWorkedHours } from '@/lib/time-entry-utils';
import { formatDateTime } from '@/lib/time-format';
import { appTimeZone, momentIn } from '@/lib/time-zone';
import type { TimeEntry } from '@/lib/types';
import { dateOf, formatHM } from './time-form';

/** Ends a forgotten timer when the work really ended. Mounted while open. */
export function StopAtModal({ entry, onStop, onClose }: { entry: TimeEntry; onStop?: () => void; onClose: () => void }) {
  const { stopTimerAt, getProject } = useApp();
  const project = getProject(entry.project_id)?.name;
  const zone = appTimeZone();
  const [openedAt] = useState(() => Date.now());
  const [date, setDate] = useState(() => dateOf(entry.start_time, zone));
  const [time, setTime] = useState('');
  const at = time ? momentIn(`${date}T${time}`, zone) : NaN;
  const stopped = Number.isNaN(at) ? entry : applyTimerAction(entry, 'stop_at', new Date(at).toISOString());
  const problem = !time ? null
    : at > openedAt ? 'Pick a time that has passed'
      : stopped === entry ? `Pick a time after the timer started, ${formatDateTime(entry.start_time)}` : null;
  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Stop timer"
      size="sm"
      primaryAction={{ label: 'Stop timer', disabled: !time || !!problem, onClick: () => { onStop?.(); stopTimerAt(entry.id, new Date(at).toISOString()); onClose(); } }}
    >
      <div className="space-y-3">
        <p className="text-sm text-zinc-300">Set when you finished{project ? ` on ${project}` : ''}. Time after that is taken off.</p>
        <div className="grid grid-cols-2 gap-2">
          <DateInput label="Day" value={date} onChange={setDate} />
          <TimeInput label="Finished at" value={time} onChange={setTime} />
        </div>
        <p className={`min-h-4 text-xs ${problem ? 'text-red-300' : 'text-zinc-400'}`} role={problem ? 'alert' : undefined}>
          {problem ?? (time ? `Saves ${formatHM(getWorkedHours(stopped))}` : `Started ${formatDateTime(entry.start_time)}`)}
        </p>
      </div>
    </Modal>
  );
}
