'use client';

import { useId, useRef, useState } from 'react';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SaveBar } from '@/components/ui/SaveBar';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { defaultCalendar, type ScheduleCalendar } from '@/lib/project-scheduling';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { workspaceDaysRead } from '@/lib/reads';
import { useApp } from '@/lib/store';
import { DAY_OFF_LABEL } from '@/lib/template-ui';
import type { Project } from '@/lib/types';
import { daysSummary, NO_WORKSPACE_DAYS } from '@/lib/working-days';
import { WorkingDaysFields } from './WorkingDaysFields';

/** A project with no calendar of its own. */
const followsWorkspace: ScheduleCalendar = { ...defaultCalendar, use_workspace_days: true };

export const policyNames = { warn: 'Warn only', consume: 'Use spare time', preserve: 'Keep planned gaps' };

/** What a saved calendar means: with the workspace's days on, the project's own do not count. */
function calendarKey(value: ScheduleCalendar) {
  return JSON.stringify(value.use_workspace_days ? [value.policy] : [value.policy, [...value.weekdays].sort(), [...value.holidays].sort(), value.day_off ?? null]);
}

export function ProjectCalendarPanel({ project, close }: { project: Project; close: () => void }) {
  const { updateProject } = useApp();
  const { isDemoMode } = useDemo();
  const title = useId();
  const shared = useRead(workspaceDaysRead(isDemoMode)).data?.calendar ?? NO_WORKSPACE_DAYS;
  const saved = project.schedule_calendar ?? followsWorkspace;
  const [base, setBase] = useState(saved);
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const dirty = calendarKey(draft) !== calendarKey(base);
  const valid = !!draft.use_workspace_days || !!draft.weekdays.length;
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
    if (writing.current || !dirty || stale || !valid) return;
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
      footer={<SaveBar placement="panel" dirty={dirty || stale} saving={saving} disabled={blocked || !valid}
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
        <Toggle label="Use the workspace's working days" checked={!!draft.use_workspace_days} disabled={blocked}
          onChange={use => change({ use_workspace_days: use, ...(use ? {} : { weekdays: shared.weekdays, holidays: shared.holidays, day_off: null }) })}
          description={draft.use_workspace_days ? `${daysSummary(shared)}. An Owner changes them in Settings > Workspace.` : 'Off: this project keeps its own.'} />
        {!draft.use_workspace_days && <WorkingDaysFields value={draft} onChange={change} disabled={blocked}
          unset={{ label: 'As the workspace does', detail: shared.day_off ? DAY_OFF_LABEL[shared.day_off] : 'Next working day where steps follow each other' }} />}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {stale && <p role="alert" className="text-sm text-red-300">This calendar changed. Load the latest settings before editing. This replaces your draft.</p>}
      </div>
    </TaskPanelShell>
  );
}
