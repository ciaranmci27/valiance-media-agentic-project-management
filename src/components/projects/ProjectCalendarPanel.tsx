'use client';

import { useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { IconButton } from '@/components/ui/IconButton';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SaveBar } from '@/components/ui/SaveBar';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { defaultCalendar, type ScheduleCalendar } from '@/lib/project-scheduling';
import { useRegion } from '@/lib/region/context';
import { WEEKDAY_NAMES } from '@/lib/schedules';
import { isApiDate } from '@/lib/schemas/shared';
import { useApp } from '@/lib/store';
import { formatCalendarDay } from '@/lib/time-format';
import type { Project } from '@/lib/types';

export const policyNames = { warn: 'Warn only', consume: 'Use spare time', preserve: 'Keep planned gaps' };

function calendarKey(value: ScheduleCalendar) {
  return JSON.stringify([value.policy, [...value.weekdays].sort(), [...value.holidays].sort()]);
}

export function ProjectCalendarPanel({ project, close }: { project: Project; close: () => void }) {
  const { updateProject } = useApp();
  const { weekStart } = useRegion();
  const title = useId();
  const saved = project.schedule_calendar ?? defaultCalendar;
  const [base, setBase] = useState(saved);
  const [draft, setDraft] = useState(saved);
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const dirty = calendarKey(draft) !== calendarKey(base);
  const stale = !saving && calendarKey(base) !== calendarKey(saved);
  const blocked = saving || stale;
  const { requestClose, dialog } = useDiscardGuard(dirty, close, 'Your project calendar changes have not been saved.', { links: true });
  const dismiss = () => { if (!writing.current) requestClose(); };
  const change = (patch: Partial<ScheduleCalendar>) => {
    if (blocked) return;
    setDraft({ ...draft, ...patch });
    setError('');
  };
  const save = async () => {
    if (writing.current || !dirty || stale || !draft.weekdays.length) return;
    writing.current = true;
    setSaving(true);
    try {
      if (await updateProject(project.id, { schedule_calendar: draft })) {
        close();
      } else setError('Could not save the calendar. Try again.');
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };
  const discard = () => { setDraft(saved); setBase(saved); setError(''); };
  return (
    <TaskPanelShell labelledBy={title} onClose={dismiss} after={dialog}
      header={<PanelHeader id={title} title="Project calendar" detail={project.name} onClose={dismiss} />}
      footer={<SaveBar placement="panel" dirty={dirty || stale} saving={saving} disabled={blocked || !draft.weekdays.length}
        saveLabel="Apply calendar" message={stale ? 'The calendar has changed.' : 'Calendar changes can notify the team.'}
        onSave={save} onDiscard={discard} discardLabel={stale ? 'Load latest' : 'Discard'} />}>
      <div className="space-y-6 p-5">
        <RadioGroup<ScheduleCalendar['policy']> label="When dates slip"
          description="Changes apply to future previews. Task dates stay in place."
          value={draft.policy} disabled={blocked} onChange={policy => change({ policy })}
          options={[
            { value: 'warn', label: policyNames.warn, description: 'Flag conflicts and leave the next tasks where they are.' },
            { value: 'consume', label: policyNames.consume, description: 'Move the next task only when it needs more time for the handoff.' },
            { value: 'preserve', label: policyNames.preserve, description: 'Keep the working days between tasks, even when the team could start sooner.' },
          ]} />
        <fieldset className="space-y-3" disabled={blocked}>
          <legend className="text-sm font-medium text-zinc-200">Working days</legend>
          <div className="grid grid-cols-2 gap-3">
            {WEEKDAY_NAMES.map((_, i) => {
              const day = (weekStart + i) % 7;
              return <Checkbox key={day} label={WEEKDAY_NAMES[day]} checked={draft.weekdays.includes(day)}
                onChange={checked => change({ weekdays: checked ? [...draft.weekdays, day].sort() : draft.weekdays.filter(d => d !== day) })} />;
            })}
          </div>
          {!draft.weekdays.length && <p role="alert" className="text-xs text-red-300">Choose at least one working day.</p>}
        </fieldset>
        <div className="space-y-2">
          <DateInput label="Holidays" placeholder="Add a day off" value="" disabled={blocked || draft.holidays.length >= 366}
            description="Handoffs and task durations skip these dates."
            onChange={value => {
              if (!isApiDate(value)) return;
              if (draft.holidays.includes(value)) { setError('That holiday is already on the calendar.'); return; }
              change({ holidays: [...draft.holidays, value].sort() });
              setShown(Math.max(shown, draft.holidays.length + 1));
            }} />
          <ul className="divide-y divide-white/[0.06]">
            {draft.holidays.slice(0, shown).map(date => (
              <li key={date} className="flex items-center justify-between gap-2 py-1 text-sm text-zinc-200">
                {formatCalendarDay(date, { weekday: true })}
                <IconButton disabled={blocked} icon={<X />} label={'Remove ' + formatCalendarDay(date)} onClick={() => change({ holidays: draft.holidays.filter(d => d !== date) })} />
              </li>
            ))}
          </ul>
          <ShowMore shown={shown} total={draft.holidays.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="holidays" />
        </div>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {stale && <p role="alert" className="text-sm text-red-300">This calendar changed. Load the latest settings before editing. This replaces your draft.</p>}
      </div>
    </TaskPanelShell>
  );
}
