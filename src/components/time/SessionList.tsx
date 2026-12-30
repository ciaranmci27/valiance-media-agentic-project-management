'use client';

import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Lock, Pencil, Play, Trash2 } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { IconButton } from '@/components/ui/IconButton';
import { Pill, type PillTone } from '@/components/ui/Pill';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { toast } from '@/components/ui/Toast';
import { useApp } from '@/lib/store';
import { useMoney } from '@/lib/region/context';
import { entryRights } from '@/lib/time-entry-lock';
import { getWorkedHours } from '@/lib/time-entry-utils';
import { formatCalendarDay, formatTime } from '@/lib/time-format';
import { appTimeZone } from '@/lib/time-zone';
import type { SessionBilling } from '@/lib/session-billing';
import type { TeamMember, TimeEntry } from '@/lib/types';
import type { TimeEntryEdit } from '@/lib/time-writes';
import { useUndoTrash } from '@/components/projects/useUndoTrash';
import { SegmentList } from './SegmentList';
import { TaskLinks } from './TaskLinks';
import { dateOf, editedTimes, formatHM, timeOf, type TaskChoice } from './time-form';
import { WorkTypeSwitch, type WorkType } from './WorkTypeSwitch';

export type EntryViewer = Parameters<typeof entryRights>[1];

export interface HourTotal { hours: number; label: string }

/** "27h 27m billable  1h 15m non-billable": on the toolbar, and heading the list on a phone. */
export function TimeTotals({ totals, className = '' }: { totals: HourTotal[]; className?: string }) {
  return (
    <p className={`flex-wrap items-baseline gap-x-4 text-xs text-zinc-400 ${className}`}>
      {totals.map((one) => <span key={one.label}><span className="text-sm font-semibold tabular-nums text-zinc-100">{formatHM(one.hours)}</span> {one.label}</span>)}
    </p>
  );
}

export interface SessionListProps {
  entries: TimeEntry[];
  team: TeamMember[];
  viewer: Omit<EntryViewer, 'ownerRole'>;
  /** Where each client session stands on invoices; null when hours are not billed or this person does not see it. */
  billing: ReadonlyMap<string, SessionBilling> | null;
  rate: number;
  hasTypes: boolean;
  /** Approved hours wait for someone again after a correction. */
  reviewed: boolean;
  taskTitle: (id: string) => string | undefined;
  taskOptions: (linked: string[]) => TaskChoice[];
  memberOptions: SelectOption[];
  /** The person's own last session, while it can still go on. */
  resumableId: string | null;
  /** Each session says whose it is. */
  named: boolean;
  /** Hours over the sessions shown. */
  totals: HourTotal[];
}

/**
 * From a tablet up: the session, when, how long. A wide list also has where it
 * stands, unless no session has anything to say there; before that its pills
 * sit under the times. On a phone a session is two lines, its date in the
 * second, and Resume waits inside.
 */
const COLUMNS = '@2xl:grid @2xl:grid-cols-[minmax(0,1fr)_168px_64px] @4xl:grid-cols-[minmax(0,1fr)_200px_64px]';
const COLUMNS_WITH_STATUS = '@2xl:grid @2xl:grid-cols-[minmax(0,1fr)_168px_64px] @4xl:grid-cols-[minmax(0,1fr)_200px_64px_144px]';

const BILLING: Record<SessionBilling['status'], { label: string; tone: PillTone }> = {
  paid: { label: 'Paid', tone: 'good' },
  partial: { label: 'Partly paid', tone: 'waiting' },
  invoiced: { label: 'Invoiced, unpaid', tone: 'waiting' },
  not_invoiced: { label: 'Not invoiced yet', tone: 'neutral' },
};

/** What sets a session apart, as pills. Hours still to invoice are the usual case, so they only say so inside. */
function pillsOf(entry: TimeEntry, { billing, hasTypes }: Pick<SessionListProps, 'billing' | 'hasTypes'>): Array<{ label: string; tone: PillTone }> {
  const status = billing?.get(entry.id)?.status;
  return [
    ...(entry.work_type === 'internal' && hasTypes ? [{ label: 'Non-billable', tone: 'neutral' as const }] : []),
    ...(entry.approval_status === 'pending' ? [{ label: 'Waiting for approval', tone: 'waiting' as const }] : []),
    ...(entry.approval_status === 'rejected' ? [{ label: 'Rejected', tone: 'problem' as const }] : []),
    ...(status && status !== 'not_invoiced' ? [BILLING[status]] : []),
  ];
}

const rowId = (id: string) => `session-${id}`;

/**
 * Focus after a session goes: to the one after it, else before it, else to the
 * control before the list. A deleted one leaves only when the server answers.
 */
function useFocusAfter(entries: TimeEntry[]) {
  const list = useRef<HTMLElement>(null);
  const leaving = useRef<{ row: HTMLElement; next: HTMLElement[] } | null>(null);
  const settle = () => {
    const gone = leaving.current;
    if (!gone || gone.row.isConnected) return;
    leaving.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    gone.next.find((node) => node.isConnected)?.focus();
  };
  useEffect(settle, [entries]);
  // The last one takes the list with it.
  useEffect(() => settle, []);
  /** Say who is about to go; null when it stays after all. */
  const leave = (id: string | null) => {
    const row = id && document.getElementById(rowId(id));
    if (!row || !list.current) {
      leaving.current = null;
      return;
    }
    const rows = [...list.current.querySelectorAll<HTMLElement>('[id^="session-"]')];
    const at = rows.indexOf(row);
    const above = [...document.querySelectorAll('button')].filter((one) => one.offsetParent && list.current!.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_PRECEDING);
    leaving.current = { row, next: [...rows.slice(at + 1), ...rows.slice(0, at).reverse(), ...above.slice(-1)] };
  };
  return { list, leave };
}

/** Finished sessions, a line each, by day. Apart from the timer, so nothing here renders while it ticks. */
export const SessionList = memo(function SessionList(props: SessionListProps) {
  const zone = appTimeZone();
  const [editingId, setEditingId] = useState<string | null>(null);
  // Left the editor: its row comes back open, as it was.
  const [editedId, setEditedId] = useState<string | null>(null);
  const { list: region, leave } = useFocusAfter(props.entries);
  const days = useMemo(() => {
    const groups = new Map<string, TimeEntry[]>();
    for (const entry of [...props.entries].sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time))) {
      const day = dateOf(entry.start_time, zone);
      groups.set(day, [...(groups.get(day) ?? []), entry]);
    }
    return [...groups];
  }, [props.entries, zone]);
  const columns = props.entries.some((entry) => pillsOf(entry, props).length > 0) ? COLUMNS_WITH_STATUS : COLUMNS;

  return (
    <section ref={region} className="@container glass-card divide-y divide-white/[0.06] overflow-hidden rounded-xl" aria-label="Sessions">
      <TimeTotals totals={props.totals} className="flex bg-white/[0.025] px-4 py-2.5 sm:hidden" />
      {days.map(([day, list]) => (
        <div key={day} className="@2xl:flex">
          <div className="hidden w-28 flex-shrink-0 pb-3 pl-4 pt-3.5 text-xs @2xl:block @4xl:w-32 lg:pl-5">
            <h3 className="font-medium text-zinc-300">{formatCalendarDay(day, { weekday: true })}</h3>
            {list.length > 1 && <p className="mt-1 tabular-nums text-zinc-400">{formatHM(list.reduce((sum, entry) => sum + getWorkedHours(entry), 0))} total</p>}
          </div>
          <div className="min-w-0 flex-1 divide-y divide-white/[0.05]">
            {list.map((entry) => (editingId === entry.id
              ? <SessionEditor key={entry.id} {...props} entry={entry} onClose={() => { setEditingId(null); setEditedId(entry.id); }} />
              : <SessionRow key={entry.id} {...props} columns={columns} startsOpen={editedId === entry.id} entry={entry} onEdit={() => setEditingId(entry.id)} onLeave={leave} />))}
          </div>
        </div>
      ))}
    </section>
  );
});

const rightsOf = (entry: TimeEntry, { viewer, team }: Pick<SessionListProps, 'viewer' | 'team'>) =>
  entryRights(entry, { ...viewer, ownerRole: team.find((member) => member.id === entry.member_id)?.role });

function SessionRow({ entry, columns, startsOpen, onEdit, onLeave, ...props }: SessionListProps & {
  entry: TimeEntry; columns: string; startsOpen: boolean; onEdit: () => void;
  /** It is about to go, or null: it stays. */
  onLeave: (id: string | null) => void;
}) {
  const { deleteTimeEntry, updateTimeEntry, resumeStoppedTimer, unsavedTime, retryTimeEntry, discardTimeEntry } = useApp();
  const undoTrash = useUndoTrash();
  const money = useMoney();
  const detailsId = useId();
  const [open, setOpen] = useState(startsOpen);
  const [asking, setAsking] = useState<'trash' | 'discard' | null>(null);
  const zone = appTimeZone();
  const member = props.team.find((one) => one.id === entry.member_id);
  const rights = rightsOf(entry, props);
  const unsaved = unsavedTime.get(entry.id);
  const billing = props.billing?.get(entry.id);
  const pills = pillsOf(entry, props).map((pill) => <Pill key={pill.label} tone={pill.tone}>{pill.label}</Pill>);
  const taskIds = entry.task_ids ?? [];
  const tasks = taskIds.map(props.taskTitle).filter(Boolean).join(', ');
  const parts = entry.segments?.length ?? 0;
  // The tasks say what it was when the words do not.
  const title = entry.description || tasks;
  const under = [props.named && (member?.name || 'Unknown'), !open && entry.description && tasks].filter(Boolean).join(' · ');
  const times = `${formatTime(entry.start_time, zone)} to ${entry.end_time ? formatTime(entry.end_time, zone) : 'now'}`;
  const when = `${times}${parts > 1 ? `, ${parts} parts` : ''}`;
  // What follows the row lines up with its words, past the avatar.
  const indent = props.named ? 'pl-[3.125rem]' : 'pl-4';
  const canChange = rights.notes && !unsaved;
  const resumes = entry.id === props.resumableId && rights.time && !unsaved;

  // Time asks before it goes, and still leaves an Undo (DESIGN.md Rule 6).
  const what = `${formatHM(getWorkedHours(entry))} on ${formatCalendarDay(dateOf(entry.start_time, zone), { weekday: true })}, ${times}${entry.member_id === props.viewer.memberId ? '' : `, by ${member?.name || 'Unknown'}`}.`;
  const remove = async () => {
    onLeave(entry.id);
    if (await deleteTimeEntry(entry.id)) undoTrash('project_time_entries', entry.id, { message: 'Time entry moved to Trash' });
    else onLeave(null);
  };
  const discard = () => {
    onLeave(entry.id);
    discardTimeEntry(entry.id);
  };

  return (
    <div className={`transition-colors ${open ? 'bg-white/[0.03]' : 'hover:bg-white/[0.02]'}`}>
      <div className="relative">
        <button
          id={rowId(entry.id)} type="button" aria-expanded={open} aria-controls={open ? detailsId : undefined} onClick={() => setOpen(!open)}
          className="flex w-full items-start gap-3 py-3 pl-4 pr-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
        >
          <span className={`flex min-w-0 flex-1 items-start gap-3 @2xl:gap-4 ${columns}`}>
            <span className="flex min-w-0 flex-1 items-start gap-2.5">
              {props.named && <Avatar name={member?.name || '?'} src={member?.avatar} size="sm" />}
              <span className="min-w-0 flex-1">
                <span className={`block text-sm ${title ? 'text-zinc-100' : 'text-zinc-500'} ${open ? 'whitespace-pre-line break-words' : 'truncate'}`}>{title || 'No description'}</span>
                {under && <span className={`mt-0.5 truncate text-xs text-zinc-400 @2xl:block ${open ? 'block' : 'hidden'}`}>{under}</span>}
                <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-zinc-400 @2xl:hidden">
                  <span>{formatCalendarDay(dateOf(entry.start_time, zone))}, {times}</span>
                  {pills}
                </span>
              </span>
            </span>
            <span className="mt-0.5 hidden whitespace-nowrap text-xs tabular-nums text-zinc-400 @2xl:block">
              {when}
              {pills.length > 0 && <span className="mt-1 flex flex-wrap gap-1 @4xl:hidden">{pills}</span>}
            </span>
            <span className="flex-shrink-0 text-right text-sm font-semibold tabular-nums text-zinc-100">{formatHM(getWorkedHours(entry))}</span>
            {columns === COLUMNS_WITH_STATUS && <span className="hidden flex-wrap gap-1 @4xl:flex">{pills}</span>}
          </span>
          {/* Room for Resume, in every row of a wide list so the columns hold. */}
          {props.resumableId && <span className="hidden w-7 flex-shrink-0 @2xl:block" />}
          <ChevronDown size={16} className={`mt-0.5 flex-shrink-0 text-zinc-400 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        {resumes && (
          <div className="absolute right-9 top-2 hidden @2xl:block">
            <IconButton size="sm" icon={<Play />} label="Resume" onClick={() => resumeStoppedTimer(entry.id)} />
          </div>
        )}
      </div>
      {entry.approval_status === 'rejected' && entry.rejection_reason && <p className={`pb-3 pr-3 text-xs text-red-300 ${indent}`}>{entry.rejection_reason}</p>}
      {unsaved && (
        <p className={`flex flex-wrap items-center gap-x-2 gap-y-1 pb-3 pr-3 text-xs text-red-300 ${indent}`} role="alert">
          Not saved: {unsaved.reason}
          <Button size="sm" variant="secondary" onClick={() => retryTimeEntry(entry.id)}>Try again</Button>
          <Button size="sm" variant="ghost" onClick={() => setAsking('discard')}>Discard</Button>
        </p>
      )}
      {open && (
        <div id={detailsId} className={`space-y-2.5 pb-3 pl-4 pr-3 ${props.named ? '@2xl:pl-[3.125rem]' : ''}`}>
          {parts > 1 && <SegmentList stacked entry={entry} canEdit={rights.time && !unsaved} />}
          <TaskLinks
            options={props.taskOptions(taskIds)} value={taskIds} readOnly={!canChange}
            onChange={(ids) => void updateTimeEntry(entry.id, { task_ids: ids }, { quiet: true })}
          />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-zinc-400">
            {billing && <span className="tabular-nums">{BILLING[billing.status].label}, {money(billing.total)} at {money(entry.hourly_rate ?? props.rate)}/hr</span>}
            {rights.lock && <span className="inline-flex items-center gap-1"><Lock size={11} aria-hidden="true" />{rights.lock}</span>}
            {canChange && (
              <div className="ml-auto flex items-center gap-1.5">
                {rights.remove && <IconButton size="sm" tone="danger" icon={<Trash2 />} label="Move to Trash" onClick={() => setAsking('trash')} />}
                {resumes && <Button size="sm" variant="secondary" className="@2xl:hidden" icon={<Play size={12} aria-hidden="true" />} onClick={() => resumeStoppedTimer(entry.id)}>Resume</Button>}
                <Button size="sm" variant="secondary" icon={<Pencil size={12} aria-hidden="true" />} onClick={onEdit}>Edit</Button>
              </div>
            )}
          </div>
        </div>
      )}
      {asking && (
        <ConfirmDialog
          isOpen trash={asking === 'trash'} onClose={() => setAsking(null)} onConfirm={asking === 'trash' ? () => void remove() : discard}
          title={asking === 'trash' ? 'Move this time entry to Trash?' : 'Discard this time entry?'}
          message={asking === 'trash' ? what : `${what} It was never saved, so this cannot be undone.`}
          confirmLabel={asking === 'trash' ? undefined : 'Discard'}
        />
      )}
    </div>
  );
}

function SessionEditor({ entry, onClose, ...props }: SessionListProps & { entry: TimeEntry; onClose: () => void }) {
  const { updateTimeEntry } = useApp();
  const zone = appTimeZone();
  const rights = rightsOf(entry, props);
  const [form, setForm] = useState(() => ({
    date: dateOf(entry.start_time, zone), startTime: timeOf(entry.start_time, zone), endTime: timeOf(entry.end_time ?? entry.start_time, zone),
    description: entry.description, memberId: entry.member_id, taskIds: entry.task_ids ?? [],
    workType: (entry.work_type === 'internal' ? 'internal' : 'client') as WorkType,
  }));
  const [error, setError] = useState('');
  const set = (change: Partial<typeof form>) => { setForm({ ...form, ...change }); setError(''); };

  const save = async () => {
    const fields: TimeEntryEdit = {};
    if (form.description !== entry.description) fields.description = form.description;
    if ([...form.taskIds].sort().join() !== [...(entry.task_ids ?? [])].sort().join()) fields.task_ids = form.taskIds;
    if (rights.type && form.workType !== (entry.work_type ?? 'client')) fields.work_type = form.workType;
    if (rights.time) {
      if (form.memberId !== entry.member_id) fields.member_id = form.memberId;
      const times = editedTimes(entry, form, zone);
      if (times && 'error' in times) {
        setError(times.error);
        return;
      }
      Object.assign(fields, times);
    }
    onClose();
    if (!Object.keys(fields).length) return;
    const again = rights.resubmits && props.reviewed && ('segments' in fields || 'work_type' in fields);
    if (await updateTimeEntry(entry.id, fields)) toast('success', again ? 'Entry saved and sent back for approval' : 'Entry saved');
  };

  return (
    <div className="space-y-3 bg-white/[0.03] px-4 py-4">
      <Textarea autoResize rows={1} maxHeight={168} aria-label="Description" value={form.description} onChange={(description) => set({ description })} placeholder="What did you work on?" />
      <TaskLinks options={props.taskOptions(form.taskIds)} value={form.taskIds} onChange={(taskIds) => set({ taskIds })} />
      {rights.time && (
        <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <div className="col-span-2 @2xl:col-span-1"><DateInput ariaLabel="Date" value={form.date} onChange={(date) => set({ date })} /></div>
          <TimeInput value={form.startTime} onChange={(startTime) => set({ startTime })} placeholder="Start" />
          <TimeInput value={form.endTime} onChange={(endTime) => set({ endTime })} placeholder="End" />
        </div>
      )}
      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {rights.time && props.viewer.managesAll && props.memberOptions.length > 1 && (
          <div className="w-full min-w-0 @2xl:w-52"><Select ariaLabel="Person" value={form.memberId} onChange={(memberId) => set({ memberId })} options={props.memberOptions} /></div>
        )}
        {rights.type && props.hasTypes && <WorkTypeSwitch value={form.workType} onChange={(workType) => set({ workType })} />}
        <p className="min-w-0 flex-1 text-xs text-zinc-400">
          {rights.lock ? `${rights.lock}. Only the description and linked tasks can change.`
            : rights.resubmits && props.reviewed ? 'New times go back for approval.' : null}
        </p>
        <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" onClick={() => void save()}>Save</Button>
      </div>
    </div>
  );
}
