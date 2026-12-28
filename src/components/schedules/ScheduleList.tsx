'use client';

import { useState } from 'react';
import { CalendarClock, Edit, Eye, Info, Pause, Repeat, Trash2, X } from 'lucide-react';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { schedulesRead } from '@/lib/reads';
import { timeAgo } from '@/lib/task-times';
import { occurrenceLabel, type ScheduleView } from '@/lib/schedules';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { ShowMore } from '@/components/ui/ShowMore';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { toast } from '@/components/ui/Toast';
import { UndoLine } from '@/components/ui/UndoLine';
import {
  dismissRemoved, errorText, removeSchedule, scheduleStatusLine, setSchedulePaused, undoRemoveSchedule, useRemovedSchedules,
} from './schedule-actions';

const PAGE = 10;

/** "Last run Nov 1", "Skipped yesterday: the previous run still has open tasks", "Failed Nov 1", or "No runs yet". */
export function lastOutcomeLabel(schedule: Pick<ScheduleView, 'last_outcome' | 'last_reason' | 'last_run_at'>): string {
  if (!schedule.last_outcome) return 'No runs yet';
  if (schedule.last_outcome === 'running') return 'Running now';
  const ago = schedule.last_run_at ? timeAgo(schedule.last_run_at) : '';
  // "Just now" and "Yesterday" read mid-sentence in lower case; dates keep theirs.
  const when = ago && /^(Just|Yesterday)/.test(ago) ? ` ${ago.toLowerCase()}` : ago ? ` ${ago}` : '';
  if (schedule.last_outcome === 'created') return `Last run${when}`;
  const [head, ...rest] = occurrenceLabel({ status: schedule.last_outcome, reason: schedule.last_reason }).split(': ');
  return `${head}${when}${rest.length ? `: ${rest.join(': ')}` : ''}`;
}

/**
 * The Templates page's Schedules: every template that runs on its own, one
 * row each (the template, how often, where, the next run, what the last run
 * did) with Pause or Resume at hand and Edit and Remove in the row menu.
 * A removal acts at once and leaves an Undo line in its place.
 */
export function ScheduleList({ onOpen }: { onOpen: (schedule: ScheduleView) => void }) {
  const { isDemoMode } = useDemo();
  const list = useRead(schedulesRead(isDemoMode, 'template'));
  const removed = useRemovedSchedules().filter((s) => s.kind === 'template');
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = list.data?.schedules ?? [];
  const visible = rows.slice(0, limit);

  const togglePaused = async (schedule: ScheduleView) => {
    if (isDemoMode || busy) return;
    setBusy(schedule.id);
    try {
      const result = await setSchedulePaused(schedule, schedule.status !== 'paused');
      toast('success', result.status === 'paused' ? `Paused ${schedule.template_name ?? 'the schedule'}` : `Resumed ${schedule.template_name ?? 'the schedule'}`);
    } catch (error) {
      toast('error', errorText(error, 'Could not change the schedule'));
    } finally {
      setBusy(null);
    }
  };
  const remove = async (schedule: ScheduleView) => {
    if (isDemoMode) return;
    try { await removeSchedule(schedule); } catch (error) { toast('error', errorText(error, 'Could not remove the schedule')); }
  };
  const undo = async (schedule: ScheduleView) => {
    try { await undoRemoveSchedule(schedule); toast('success', 'Schedule is back'); } catch (error) { toast('error', errorText(error, 'Could not bring the schedule back')); }
  };

  const actionsFor = (schedule: ScheduleView): RowAction[] => {
    const editable = schedule.can_edit && !isDemoMode;
    const out: RowAction[] = [editable
      ? { label: 'Edit', icon: <Edit size={14} />, onClick: () => onOpen(schedule) }
      : { label: 'Open', icon: <Eye size={14} />, onClick: () => onOpen(schedule) }];
    if (editable) out.push({ label: 'Remove', icon: <Trash2 size={14} />, variant: 'danger', divider: true, onClick: () => void remove(schedule) });
    return out;
  };

  return (
    <Card id="schedules-heading" title="Schedules" icon={<CalendarClock size={16} aria-hidden="true" />} bodyClassName="pb-1"
      afterTitle={rows.length > 0 && <span className="text-xs font-normal tabular-nums text-zinc-400">{rows.length}</span>}
      description="Templates that start on their own. Add one from a template's menu.">
      {list.data && !list.data.scheduler_ready && (
        <p role="status" className="mx-4 mb-3 flex items-start gap-2 rounded-lg bg-amber-500/[0.1] px-3 py-2 text-xs text-amber-300 lg:mx-5">
          <Info size={13} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
          Schedules are saved but do not run on their own yet: the database cannot wake the app. Whoever runs this install can finish the setup.
        </p>
      )}

      {removed.map((schedule) => (
        <div key={schedule.id} className="flex items-center justify-between gap-2 border-t border-white/[0.06] px-4 py-2 lg:px-5">
          <UndoLine onUndo={() => void undo(schedule)}>Removed the {schedule.template_name ?? 'template'} schedule.</UndoLine>
          <IconButton icon={<X />} label="Dismiss" onClick={() => dismissRemoved(schedule.id)} />
        </div>
      ))}

      {list.failed && !list.data ? <EmptyState variant="error" title="Could not load the schedules" onRetry={list.reload} />
        : !list.data ? <SkeletonRows label="Loading schedules" rows={2} action /> : (
          <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]" aria-labelledby="schedules-heading">
            {visible.map((schedule) => {
              const paused = schedule.status === 'paused';
              const facts = [schedule.project_name, scheduleStatusLine(schedule), lastOutcomeLabel(schedule)].filter(Boolean) as string[];
              return (
                <li key={schedule.id} className="flex items-start gap-3 px-4 py-3 sm:items-center lg:px-5">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <button
                        type="button"
                        onClick={() => onOpen(schedule)}
                        className="min-w-0 max-w-full break-words rounded text-left text-sm font-semibold text-white transition-colors hover:text-brand-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                      >
                        {schedule.template_name ?? 'A template'}
                      </button>
                      <Pill tone={paused ? 'waiting' : 'info'} icon={paused ? <Pause /> : <Repeat />} className="min-w-0 flex-shrink">{schedule.recurrence_label}</Pill>
                    </div>
                    <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-zinc-400">
                      {facts.map((fact, i) => (
                        <span key={fact} className={`min-w-0 max-w-full break-words ${i === 1 && paused ? 'text-amber-300' : ''}`}>{fact}</span>
                      ))}
                    </p>
                  </div>
                  <div className="flex flex-shrink-0 items-center gap-1">
                    {schedule.can_edit && schedule.status !== 'ended' && (
                      <Button
                        variant="secondary"
                        onClick={() => void togglePaused(schedule)}
                        disabled={isDemoMode || busy === schedule.id}
                        aria-label={`${paused ? 'Resume' : 'Pause'} ${schedule.template_name ?? 'schedule'}`}
                      >
                        {paused ? 'Resume' : 'Pause'}
                      </Button>
                    )}
                    <RowActionsMenu actions={actionsFor(schedule)} label={`Actions for the ${schedule.template_name ?? 'template'} schedule`} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      <ShowMore shown={visible.length} total={rows.length} step={PAGE} noun="schedules" divider onMore={() => setLimit((n) => n + PAGE)} />
    </Card>
  );
}
