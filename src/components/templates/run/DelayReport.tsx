'use client';

import { useState } from 'react';
import { CalendarClock, CircleCheck } from 'lucide-react';
import type { DelayReportRow, REPORT_STATUSES } from '@/lib/delay-report';
import type { StartedWorkScope } from '@/lib/reads';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { StatStrip } from '@/components/ui/StatStrip';
import { SubNav } from '@/components/ui/Tabs';
import { Select } from '@/components/ui/inputs/Select';
import { count } from './run-words';
import { useDelayReport } from './useStartedWork';

type Status = (typeof REPORT_STATUSES)[number];
const STATUS: { value: Status; label: string }[] = [{ value: 'in_progress', label: 'In progress' }, { value: 'finished', label: 'Finished' }, { value: 'all', label: 'Everything' }];
const NAMES_SHOWN = 3;

/**
 * What delays cost: the working days work finishes later than first planned,
 * by the reason people gave or by who it waited on. The parts add up to the
 * total above them, whichever way they are split.
 */
export function DelayReport({ scope }: { scope: StartedWorkScope }) {
  const [status, setStatus] = useState<Status>('in_progress');
  const [by, setBy] = useState<'reason' | 'who'>('reason');
  const { data, failed, reload } = useDelayReport(scope, status);
  if (failed) return <EmptyState framed variant="error" title="Could not load the delays" onRetry={reload} />;
  const rows = data ? (by === 'reason' ? data.by_reason : data.by_waiting) : [];
  const most = Math.max(1, ...rows.map((row) => row.days));
  const notes = data && [
    data.paused ? 'Paused work is left out.' : null,
    data.complete ? null : 'Only the newest 1,000 are counted.',
  ].filter(Boolean).join(' ');
  return (
    <div className="space-y-6">
      <StatStrip label="Delays in working days" loading={!data} stats={[
        { label: 'Days lost', value: data?.lost ?? null, tone: data?.lost ? 'danger' : undefined, context: 'Working days' },
        { label: 'Won back', value: data?.won_back ?? null, context: 'Finished or moved earlier' },
        { label: 'Date was wrong', value: data?.corrected ?? null, context: 'Put right, not a delay' },
        { label: 'Later in all', value: data?.later ?? null, context: data ? `${data.late_runs} of ${data.runs} ${data.runs === 1 ? 'finishes' : 'finish'} late` : ' ' },
      ]} />
      <Card title="Where the days went" icon={<CalendarClock />} className="overflow-hidden" bodyClassName="pb-1"
        toolbar
        action={(
          <>
            <SubNav label="Split delays" active={by} onChange={setBy} items={[{ key: 'reason', label: 'By reason' }, { key: 'who', label: 'By who' }]} />
            <Select className="w-36" ariaLabel="Work to count" value={status} onChange={(value) => setStatus(value as Status)} options={STATUS} />
          </>
        )}>
        {!data ? <SkeletonRows label="Loading the delays" />
          : !rows.length ? <EmptyState compact icon={<CircleCheck />} title={data.runs ? 'No days lost' : status === 'in_progress' ? 'Nothing in progress' : 'Nothing finished yet'} description={data.runs ? 'Reasons people give for later dates show here.' : undefined} />
            : <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">{rows.map((row) => <Bar key={`${row.kind}:${row.id ?? row.name}`} row={row} by={by} most={most} />)}</ul>}
        {notes && <p className="border-t border-white/[0.06] px-4 py-2.5 text-xs text-zinc-400 lg:px-5">{notes}</p>}
      </Card>
    </div>
  );
}

function Bar({ row, by, most }: { row: DelayReportRow; by: 'reason' | 'who'; most: number }) {
  const [all, setAll] = useState(false);
  const label = row.name ?? (row.kind === 'unrecorded' ? 'Not recorded' : by === 'reason' ? 'No reason given' : 'Nobody named');
  const names = all ? row.runs : row.runs.slice(0, NAMES_SHOWN);
  const more = row.runs.length - names.length;
  return (
    <li className="px-4 py-3 lg:px-5">
      <div className="flex items-baseline justify-between gap-4">
        <span className={`min-w-0 break-words text-sm ${row.name ? 'font-medium text-zinc-100' : 'text-zinc-400'}`}>{label}</span>
        <span className="flex-shrink-0 text-sm tabular-nums text-zinc-200">{row.days ? count(row.days, 'day') : 'No days'}</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden="true">
        <div className={`h-full rounded-full ${row.name ? 'bg-brand-400' : 'bg-zinc-500'}`} style={{ width: `${(row.days / most) * 100}%` }} />
      </div>
      <p className="mt-2 break-words text-xs text-zinc-400">
        {row.kind === 'unrecorded' ? 'The finish moved without a reason to go with it, such as a holiday added. ' : row.days ? '' : 'Did not move the finish. '}
        {names.map((run) => (row.runs.length > 1 ? `${run.name} (${count(run.days, 'day')})` : run.name)).join(', ')}
        {more > 0 && <> <button type="button" onClick={() => setAll(true)} className="rounded font-medium text-zinc-300 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">and {more} more</button></>}
      </p>
    </li>
  );
}
