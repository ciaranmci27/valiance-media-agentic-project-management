'use client';

import { useId, useState } from 'react';
import Modal from '@/components/ui/Modal';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { SubNav } from '@/components/projects/TabLayout';
import { useApp } from '@/lib/store';
import { appTimeZone, dayKeyIn, momentIn } from '@/lib/time-zone';
import { TaskLinks } from './TaskLinks';
import { typedRange, type TaskChoice } from './time-form';
import { WorkTypeSwitch, type WorkType } from './WorkTypeSwitch';

/** Time worked without the timer. Mounted while open. */
export function AddTimeModal({ projectId, memberId, memberOptions, taskOptions, defaultType, hasTypes, onClose }: {
  projectId: string;
  memberId: string;
  /** Who it can be for; one person leaves the field out. */
  memberOptions: SelectOption[];
  taskOptions: TaskChoice[];
  defaultType: WorkType;
  hasTypes: boolean;
  onClose: () => void;
}) {
  const { addTimeEntry } = useApp();
  const form = useId();
  const zone = appTimeZone();
  const [by, setBy] = useState<'end' | 'length'>('end');
  const [person, setPerson] = useState(memberId);
  const [date, setDate] = useState(() => dayKeyIn(new Date(), zone));
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [hours, setHours] = useState<number | ''>('');
  const [minutes, setMinutes] = useState<number | ''>('');
  const [description, setDescription] = useState('');
  const [taskIds, setTaskIds] = useState<string[]>([]);
  // The project's own default until the person picks.
  const [workType, setWorkType] = useState<WorkType | null>(null);
  const [error, setError] = useState('');

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    let range = typedRange({ date, startTime, endTime }, zone);
    if (by === 'length') {
      const start = momentIn(`${date}T${startTime}`, zone);
      const length = ((hours || 0) * 60 + (minutes || 0)) * 60_000;
      range = Number.isNaN(start) ? { error: 'Set a date and a start' } : length > 0 ? { start, end: start + length } : { error: 'Set how long it took' };
    }
    if ('error' in range) {
      setError(range.error);
      return;
    }
    addTimeEntry({
      project_id: projectId, member_id: person, description, task_ids: taskIds,
      start_time: new Date(range.start).toISOString(), end_time: new Date(range.end).toISOString(),
      ...(workType ? { work_type: workType } : {}),
    });
    onClose();
  };

  return (
    <Modal isOpen onClose={onClose} title="Add time" primaryAction={{ label: 'Add time', form }}>
      <form id={form} onSubmit={submit} className="space-y-3">
        <Textarea autoResize rows={2} maxHeight={168} label="Description" value={description} onChange={setDescription} placeholder="What did you work on?" autoFocus />
        <TaskLinks options={taskOptions} value={taskIds} onChange={setTaskIds} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <DateInput label="Date" value={date} onChange={setDate} />
          {memberOptions.length > 1 && <Select label="Person" value={person} onChange={setPerson} options={memberOptions} />}
        </div>
        <SubNav label="Enter" active={by} onChange={setBy} items={[{ key: 'end', label: 'Start and end' }, { key: 'length', label: 'Start and length' }]} />
        <div className="grid grid-cols-2 gap-3">
          <TimeInput label="Start" value={startTime} onChange={setStartTime} />
          {by === 'end' ? <TimeInput label="End" value={endTime} onChange={setEndTime} /> : (
            <div className="grid grid-cols-2 gap-2">
              <NumberInput label="Hours" value={hours} onChange={setHours} min={0} max={23} placeholder="0" showButtons={false} />
              <NumberInput label="Minutes" value={minutes} onChange={setMinutes} min={0} max={59} placeholder="0" showButtons={false} />
            </div>
          )}
        </div>
        {hasTypes && <WorkTypeSwitch value={workType ?? defaultType} onChange={setWorkType} />}
        {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      </form>
    </Modal>
  );
}
