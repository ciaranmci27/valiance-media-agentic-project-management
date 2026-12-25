'use client';

import { useEffect, useRef, useState } from 'react';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import Modal from '@/components/ui/Modal';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { TimeZoneSelect } from '@/components/ui/TimeZoneSelect';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { useAppTimeZone } from '@/components/layout/TimeZoneSync';
import { isModuleEnabled } from '@/lib/access-control';
import { workspaceApi } from '@/lib/agent-workspace';
import type { AssistantRoutineView } from '@/lib/api/assistant-routines';
import type { MyAssistantView } from '@/lib/assistant';
import { routineSettingSchema, type RoutineChange, type RoutineId, type RoutineSetting } from '@/lib/assistant-routines';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, peekRead, setReadData, useRead } from '@/lib/query-cache';
import { WEEKDAY_SHORT } from '@/lib/schedules';
import { formatDateTime } from '@/lib/time-format';
import { ROUTINES_PATH, saveRoutine, scheduleDraft } from './routine-schedule';

const words = {
  triage: ['Inbox checks', 'Check mail every five minutes. Review the results in Inbox.'],
  'email-summary': ['Inbox summary', 'Summarize recent conversations in the inboxes you share.'],
  'open-asks': ['Open questions', 'List recent unanswered PM questions addressed to you.'],
  'invoice-drafts': ['Invoice draft notices', 'Flag new or changed drafts awaiting review. No invoices are created or sent.'],
};

type Row = AssistantRoutineView['routines'][number];
type Props = { assistant: NonNullable<MyAssistantView['assistant']>; onChanged?: () => void; triageOnly?: boolean };

export function AssistantRoutines(props: Props) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  if (isDemoMode || !teamMemberId || !isModuleEnabled(access, 'agents')) return null;
  const identity = [teamMemberId, props.assistant.id, access?.modules?.join(',')].join(':');
  return <Routines key={identity} {...props} identity={identity} />;
}

function Routines({ assistant, identity, onChanged, triageOnly }: Props & { identity: string }) {
  const read = {
    key: 'assistant-routines:' + identity,
    tables: ['assistant_preferences', 'assistant_routine_outcomes', 'assistant_key_support', 'api_keys', 'communications.inbox_access', 'business_settings', 'team_members', 'team_member_permissions', 'role_permissions'],
    load: () => workspaceApi<AssistantRoutineView>(ROUTINES_PATH),
  };
  const { data, failed, reload, revalidating, refreshFailed } = useRead(read);
  const [editing, setEditing] = useState<{ row: Row; version: string | null } | null>(null);
  const [saving, setSaving] = useState<RoutineId | null>(null);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!lock.current && document.visibilityState === 'visible' && container.current?.getClientRects().length) reload();
    }, 60_000);
    return () => clearInterval(timer);
  }, [reload]);
  if (failed || (data && data.agent_id !== assistant.id)) return <EmptyState compact variant="error" title="Could not load routines" onRetry={reload} />;
  if (!data) return <SkeletonRows label="Loading routines" rows={triageOnly ? 1 : 2} action className="-mx-4 lg:-mx-5" />;
  const rows = data.routines.filter(row => !triageOnly || row.id === 'triage');
  if (!rows.length && refreshFailed) return <EmptyState compact variant="error" title="Could not refresh routines" onRetry={reload} />;
  if (!rows.length) return <EmptyState compact title={triageOnly ? 'Automatic sorting unavailable' : 'No routines available'}
    description="Routines appear when your assistant reports support for them."
    action={<Button size="sm" variant="secondary" disabled={revalidating} onClick={reload}>{revalidating ? 'Checking' : 'Check again'}</Button>} />;

  const save = async (setting: RoutineChange, version = data.version) => {
    if (lock.current) return;
    lock.current = true;
    setSaving(setting.id);
    setError('');
    try {
      const { view, conflict } = await saveRoutine(workspaceApi, assistant.id, setting, version);
      if (peekRead(read) === data && view.agent_id === assistant.id) setReadData(read, () => view);
      if (conflict) {
        // The window stays open with what they typed; the next press saves over the current version.
        setEditing(open => open && { row: view.routines.find(row => row.id === open.row.id) ?? open.row, version: view.version });
        setError(editing ? 'Your routines changed somewhere else. Your schedule here is kept. Save again to use it.'
          : 'Your routines changed somewhere else. This list is up to date now, so try again.');
        return;
      }
      setEditing(null);
      onChanged?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save. Try again.');
    } finally {
      invalidateTables(['assistant_preferences']);
      setSaving(null);
      lock.current = false;
    }
  };
  const disabled = !!saving || revalidating;
  const working = assistant.state === 'working';
  return (
    <div ref={container} className="@container scroll-mt-24 space-y-3">
      {refreshFailed && <EmptyState compact variant="error" title="Could not refresh routines" description="Showing the last known schedules." onRetry={reload} />}
      {!triageOnly && <p className="wrap-anywhere text-xs text-zinc-400">
        {data.manual ? 'Saving a schedule here replaces the local one. Pausing stops both.' : 'Choose when each routine runs.'}
        {rows.some(row => row.id !== 'triage') && ` Updates go to your private chat with ${assistant.name}.`}
        {' '}One-time requests in chat leave schedules unchanged.
      </p>}
      <ul className="divide-y divide-white/[0.06]">
        {rows.map(row => {
          const { setting, outcome, id } = row;
          const zone = setting && 'time' in setting ? setting.timezone : undefined;
          const local = row.local && (!setting || (!setting.enabled && !('time' in setting)));
          const pause = setting?.enabled || (local && !setting);
          const canStart = working && row.available;
          const status = setting && !setting.enabled ? 'Paused.' : !row.available ? 'Unavailable. Check access in settings.'
            : !working ? 'Waiting for your assistant.' : !setting ? row.local ? 'Uses the local schedule, if set.' : 'No schedule set.'
            : row.next_at ? 'Next check ' + formatDateTime(row.next_at, new Date(), zone) : 'Schedule saved.';
          const toggle: RoutineChange | null = local && !pause ? { id, use_local: true }
            : id === 'triage' ? { id, enabled: !pause }
            : pause ? { id, enabled: false }
            : setting && 'time' in setting ? { ...setting, enabled: true } : null;
          return (
            <li key={id} className="grid grid-cols-1 items-center gap-x-6 gap-y-2 py-3 last:pb-0 @4xl:grid-cols-[1fr_1fr_16rem]">
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium text-zinc-200">{words[id][0]}</p>
                <p className="text-xs text-zinc-400">{row.draftOnly ? 'Check every five minutes for replies you asked me to draft. Other mail stays private.'
                  : row.local && id === 'open-asks' ? 'Track questions you’re waiting for others to answer.' : words[id][1]}</p>
              </div>
              <div className="min-w-0 space-y-1 wrap-anywhere text-xs tabular-nums">
                {setting && 'time' in setting && <p className="text-zinc-300">
                  {setting.weekdays.map(day => WEEKDAY_SHORT[day]).join(', ')} · {setting.time} · {zone}
                </p>}
                <p className="text-zinc-300" role="status">{saving === id ? 'Saving' : status}</p>
                {outcome && (
                  <p className="text-zinc-400">
                    Last run {outcome.status === 'success' ? 'completed' : outcome.status === 'failed' ? 'failed' : 'skipped'}
                    {' · '}{formatDateTime(outcome.finished_at, new Date(), zone)}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 empty:hidden @4xl:justify-end max-sm:[&>button]:grow">
                {id !== 'triage' && canStart && <Button size="sm" variant="secondary" disabled={disabled}
                  onClick={() => { setError(''); setEditing({ row, version: data.version }); }}>{setting && 'time' in setting ? 'Edit schedule' : 'Set schedule'}</Button>}
                {toggle && (canStart || pause) && (
                  <Button size="sm" variant={pause ? 'ghost' : 'secondary'} disabled={disabled} onClick={() => void save(toggle)}>
                    {pause ? local ? 'Pause local schedule' : 'Pause' : local ? 'Resume local schedule' : setting ? 'Resume' : row.draftOnly ? 'Check drafts every 5 minutes' : 'Start sorting every 5 minutes'}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {editing ? <Schedule row={editing.row} busy={!!saving} onClose={() => { if (!saving) { setEditing(null); setError(''); } }} error={error}
        onSave={setting => void save(setting, editing.version)} /> : error && <p role="alert" className="text-xs text-input-error">{error}</p>}
    </div>
  );
}

function Schedule({ row, busy, error, onClose, onSave }: {
  row: Row; busy: boolean; error: string; onClose: () => void; onSave: (setting: RoutineSetting) => void;
}) {
  const appZone = useAppTimeZone();
  const current = row.setting && 'time' in row.setting ? row.setting : null;
  const [draft] = useState(() => scheduleDraft(row.setting, appZone));
  const [time, setTime] = useState(draft.time);
  const [timezone, setZone] = useState(draft.timezone);
  const [days, setDays] = useState(draft.weekdays);
  const parsed = routineSettingSchema.safeParse({ id: row.id, enabled: true, time, timezone, weekdays: days });
  return (
    <Modal isOpen title={words[row.id][0] + ' schedule'} onClose={onClose} size="sm" primaryAction={{
      label: current?.enabled ? 'Save schedule' : 'Start routine', busy, disabled: !parsed.success, onClick: () => { if (parsed.success) onSave(parsed.data); },
    }}>
      <div className="space-y-4">
        <p className="text-sm text-zinc-300">{row.local && row.id === 'open-asks' ? 'Track questions you’re waiting for others to answer.' : words[row.id][1]}</p>
        <fieldset disabled={busy}>
          <legend className="mb-2 text-sm font-medium text-zinc-200">Repeat on</legend>
          <div className="grid grid-cols-3 gap-3">
            {WEEKDAY_SHORT.map((name, index) => <Checkbox key={name} label={name} checked={days.includes(index)}
              onChange={on => setDays(on ? [...days, index].sort() : days.filter(day => day !== index))} />)}
          </div>
        </fieldset>
        <TimeInput label="Time" value={time} onChange={setTime} disabled={busy} />
        <TimeZoneSelect visibleLabel="Time zone" value={timezone} disabled={busy} onChange={setZone} />
        {error && <p role="alert" className="text-xs text-input-error">{error}</p>}
      </div>
    </Modal>
  );
}
