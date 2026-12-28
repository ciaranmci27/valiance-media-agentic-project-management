'use client';

import { useInstantSave } from '@/components/ui/useInstantSave';
import { useId, useRef, useState } from 'react';
import { CalendarClock, ChevronDown, History } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill, sentenceCase } from '@/components/ui/Pill';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { toast } from '@/components/ui/Toast';
import { DelayDialog } from '@/components/delays/DelayDialog';
import { DelayNote } from '@/components/delays/DelayNote';
import { useTemplateRun } from '@/components/templates/run/useTemplateRun';
import { canManageAllTasks, hasPermission } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { toLocalDateString } from '@/lib/date-utils';
import { useDemo } from '@/lib/demo-context';
import { taskReadiness } from '@/lib/project-scheduling';
import { invalidateTables, useRead } from '@/lib/query-cache';
import { useApp } from '@/lib/store';
import { TASK_DATES_PAGE, taskDateHistoryRead, taskDelaysRead } from '@/lib/reads';
import { formatCalendarDay, formatDateTime } from '@/lib/time-format';
import type { Task } from '@/lib/types';
import { DetailRow } from './TaskFields';
import { relatedTasks, scheduleSummary } from './task-schedule-details';

/** What a refused save says beside its button. */
const sayWhy = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Could not save this. Try again.');

interface ScheduleProps {
  task: Task;
  canEdit: boolean;
  onOpen: (task: Task) => void;
  onPlan: () => void;
}

export function TaskSchedule(props: ScheduleProps) {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const { task } = props;
  if (!teamMemberId || (!isDemoMode && task.buffer_days === undefined)) return null;
  return <Schedule key={JSON.stringify([teamMemberId, access?.role, props.canEdit, task.project_id, task.id, isDemoMode])} {...props} />;
}

function Schedule({ task, canEdit, onOpen, onPlan }: ScheduleProps) {
  const { tasks, updateTask, reportTaskDelay } = useApp();
  const { access } = useAuth();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const id = useId();
  const { isDemoMode } = useDemo();
  // Its roles can be waited on.
  const run = useTemplateRun(open ? task.template_run_id : null).data?.run;
  const mayRead = isDemoMode || hasPermission(access, 'delays.view');
  const links = open ? relatedTasks(task, tasks) : null;
  const readiness = taskReadiness(task, links?.before ?? tasks, toLocalDateString());
  const canPlan = canEdit && canManageAllTasks(access) && task.status !== 'done' && !task.fixed_date;
  const late = !!task.delayed_since;
  const preview = [
    late && 'Delayed',
    task.start_date && 'Starts ' + formatCalendarDay(task.start_date),
    task.milestone && 'Milestone',
    task.fixed_date && 'Fixed',
    readiness === 'unknown' ? 'Check prerequisites' : sentenceCase(readiness),
  ].filter(Boolean).join(' · ');

  const save = async (patch: Partial<Task>) => {
    if (pending.current || !canEdit) return false;
    pending.current = true;
    setError('');
    setSaving(true);
    try {
      const ok = await updateTask(task.id, patch);
      if (ok) invalidateTables(['task_schedule_events']);
      else setError('Could not save this change. Try again.');
      return ok;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const choices = useInstantSave<boolean>(`task-schedule:${task.id}`);
  const choose = (patch: { milestone: boolean } | { fixed_date: boolean }) => {
    const [[field, value]] = Object.entries(patch);
    setError('');
    void choices.save(field, value, async () => {
      if (!await updateTask(task.id, patch)) throw new Error('Could not save this change. Try again.');
      invalidateTables(['task_schedule_events']);
    }, setError);
  };

  return (
    <>
      <DetailRow icon={CalendarClock} label="Schedule">
        <Button type="button" size="sm" variant="ghost" aria-label={'Schedule · ' + preview} aria-expanded={open} aria-controls={id}
          className="max-w-full text-left" onClick={() => setOpen(!open)}>
          <span className="min-w-0">{preview}</span>
          <ChevronDown size={14} aria-hidden="true" className={open ? 'shrink-0 rotate-180' : 'shrink-0'} />
        </Button>
      </DetailRow>
      <dt className="sr-only" hidden={!open}>Schedule details</dt>
      <dd id={id} hidden={!open} className="col-span-full min-w-0 space-y-4 rounded-lg bg-white/[0.03] p-4">
        {open && links && <>
          {canEdit ? (
            <>
              <div className="grid grid-cols-1 min-[420px]:grid-cols-2 items-start gap-3">
                <DateInput label="Starts" value={task.start_date ?? ''} disabled={saving} clearable
                  maxDate={task.due_date || undefined} placeholder="No start"
                  onChange={value => void save({ start_date: value || null })} />
                <NumberInput label="Wait days" precision={0} min={0} max={365} showButtons={false}
                  value={task.buffer_days ?? 0} disabled={saving}
                  onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}
                  onBlur={event => {
                    const value = Number(event.currentTarget.value);
                    if (!Number.isInteger(value) || value < 0 || value > 365) {
                      setError('Enter 0 to 365 whole working days.');
                    } else if (value !== (task.buffer_days ?? 0)) void save({ buffer_days: value });
                  }} />
              </div>
              <p className="text-xs leading-relaxed text-zinc-400">Wait days are full working days after the last prerequisite. Editing a date here changes only this task.</p>
              <div className="flex flex-wrap gap-3">
                <Checkbox size="sm" label="Milestone" checked={choices.value('milestone', !!task.milestone)} onChange={milestone => choose({ milestone })} />
                <Checkbox size="sm" label="Keep dates fixed when rescheduling" checked={choices.value('fixed_date', !!task.fixed_date)} onChange={fixed_date => choose({ fixed_date })} />
              </div>
            </>
          ) : <p className="text-xs text-zinc-300">{scheduleSummary(task)} · Wait {task.buffer_days ?? 0} working days</p>}
          {(task.baseline_start || task.baseline_due) && (
            <p className="text-xs text-zinc-400">Baseline · {scheduleSummary({ start_date: task.baseline_start, due_date: task.baseline_due ?? null })}</p>
          )}
          {links.unavailable && <p className="text-xs text-zinc-400">A prerequisite is unavailable. Check with the project lead before starting.</p>}
          <LinkedTasks label="Depends on" items={links.before} onOpen={onOpen} />
          <LinkedTasks label="Blocking" items={links.after} onOpen={onOpen} />
          {task.delayed_since && <p className="text-xs text-zinc-400">Delayed since {formatDateTime(task.delayed_since)}, without a new date yet.</p>}
          {mayRead && <TaskDelays task={task} canEdit={canEdit} />}
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {canPlan && <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={onPlan}>Preview date changes</Button>}
              <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setReporting(true)}>
                Report delay
              </Button>
              {late && <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => void save({ delay_note: null })}>Resolve delay</Button>}
            </div>
          )}
          {saving && <p role="status" className="text-xs text-zinc-400">Saving</p>}
          {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
          <div>
            <Button type="button" size="sm" variant="ghost" aria-expanded={history} icon={<History size={14} aria-hidden="true" />}
              onClick={() => setHistory(!history)}>Schedule history</Button>
            {history && !saving && <ScheduleHistory task={task} />}
          </div>
        </>}
      </dd>
      {reporting && canEdit && (
        <DelayDialog title="Report delay" run={run} newDate={task.status === 'done' ? undefined : { due: task.due_date?.slice(0, 10) ?? null }} onClose={() => setReporting(false)}
          onSave={(delay, due) => reportTaskDelay(task.id, delay, due).then(() => { toast('success', due ? 'New date saved' : 'Delay reported'); return null; }, sayWhy)} />
      )}
    </>
  );
}

function LinkedTasks({ items, label, onOpen }: { items: Task[]; label: string; onOpen: ScheduleProps['onOpen'] }) {
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const { team } = useApp();
  if (!items.length) return null;
  const names = new Map(team.map(member => [member.id, member.name]));
  return (
    <div>
      <p className="text-xs font-medium text-zinc-300">{label}</p>
      <ul className="divide-y divide-white/[0.06]">
        {items.slice(0, shown).map(task => (
          <li key={task.id}>
            <button type="button" onClick={() => onOpen(task)}
              className="flex w-full items-center gap-2 rounded py-2 text-left hover:text-brand-300 focus-visible:ring-2 focus-visible:ring-brand-500">
              <span className="min-w-0 flex-1 break-words">
                {task.title}
                <span className="block text-xs text-zinc-400">
                  {scheduleSummary(task)} · {task.assignee_ids.length ? task.assignee_ids.map(id => names.get(id)).filter(Boolean).join(', ') || 'Assigned' : 'Unassigned'}
                </span>
              </span>
              <Pill tone={task.status === 'done' ? 'good' : 'neutral'} dot>{sentenceCase(task.status)}</Pill>
            </button>
          </li>
        ))}
      </ul>
      <ShowMore shown={shown} total={items.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="tasks" />
    </div>
  );
}

/** What was said about it being late, newest first. A reason can be put right; what it said before is kept. */
function TaskDelays({ task, canEdit }: { task: Task; canEdit: boolean }) {
  const { correctDelay } = useApp();
  const { isDemoMode } = useDemo();
  const read = useRead(taskDelaysRead(task.id, isDemoMode));
  const run = useTemplateRun(task.template_run_id).data?.run;
  const [fixing, setFixing] = useState<string | null>(null);
  const [shown, setShown] = useState(3);
  if (read.failed && !read.data) return <EmptyState compact variant="error" title="Could not load the delays" onRetry={read.reload} />;
  if (!read.data?.length) return null;
  const delays = read.data;
  const open = delays.find(delay => delay.id === fixing);
  return (
    <div>
      <p className="text-xs font-medium text-zinc-300">Delays</p>
      <ul className="divide-y divide-white/[0.06]">
        {delays.slice(0, shown).map(delay => (
          <li key={delay.id} className="flex items-start gap-3 py-2">
            <div className="min-w-0 flex-1">
              <DelayNote delay={delay} />
              <p className="mt-0.5 text-xs text-zinc-400">
                {[delay.days ? `${delay.days} working ${delay.days === 1 ? 'day' : 'days'}` : null, delay.by?.name, formatDateTime(delay.first_said_at ?? delay.created_at)].filter(Boolean).join(' · ')}
              </p>
            </div>
            {canEdit && <Button type="button" size="sm" variant="ghost" onClick={() => setFixing(delay.id)} aria-label="Change this reason">Change</Button>}
          </li>
        ))}
      </ul>
      <ShowMore shown={shown} total={delays.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="delays" />
      {open && (
        <DelayDialog key={open.id} title="Change the reason" delay={open} run={run} onClose={() => setFixing(null)}
          onSave={delay => correctDelay(open.id, delay).then(() => { toast('success', 'Reason saved'); return null; }, sayWhy)} />
      )}
    </div>
  );
}

function ScheduleHistory({ task, page = 1 }: { task: Task; page?: number }) {
  const { isDemoMode } = useDemo();
  const [more, setMore] = useState(false);
  const read = useRead(isDemoMode ? null : taskDateHistoryRead(task.id, page));
  if (isDemoMode) return <p className="mt-2 text-xs text-zinc-400">The demo keeps only the latest dates.</p>;
  if (read.failed && !read.data) return <EmptyState compact variant="error" title="Could not load schedule history" onRetry={read.reload} />;
  if (!read.data) return <p role="status" className="mt-2 text-xs text-zinc-400">Loading history</p>;
  const { entries, total } = read.data;
  if (!entries.length) return page > 1 ? null : <EmptyState compact title="No schedule changes" description="Date changes and delays appear here." />;
  const shown = (page - 1) * TASK_DATES_PAGE + entries.length;
  return (
    <>
      <ol className="divide-y divide-white/[0.06] text-xs text-zinc-400">
        {entries.map(event => (
          <li key={event.id} className="space-y-1 py-2">
            <p>{event.kind === 'dates' ? 'Dates changed' : event.kind === 'delay' ? 'Delay reported' : 'Delay resolved'} · {formatDateTime(event.recorded_at)}</p>
            {event.delay ? <DelayNote delay={event.delay} /> : event.note && <p className="whitespace-pre-wrap break-words text-zinc-200">{event.note}</p>}
            {(event.previous_due !== event.due_date || event.previous_start !== event.start_date) && (
              <p>{scheduleSummary({ start_date: event.previous_start, due_date: event.previous_due })} → {scheduleSummary(event)}</p>
            )}
          </li>
        ))}
      </ol>
      {more && shown < total ? <ScheduleHistory task={task} page={page + 1} /> :
        <ShowMore shown={shown} total={total} step={TASK_DATES_PAGE} onMore={() => setMore(true)} noun="changes" />}
    </>
  );
}
