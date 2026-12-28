'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CalendarCog, CircleCheck, History, LayoutTemplate, Users } from 'lucide-react';
import { STARTED_WORK_PAGE, type StartedWorkScope } from '@/lib/reads';
import { useApp } from '@/lib/store';
import type { TemplateRunFilter, TemplateRunRow } from '@/lib/template-run-list';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { ShowMore } from '@/components/ui/ShowMore';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { StatStrip } from '@/components/ui/StatStrip';
import { Select } from '@/components/ui/inputs/Select';
import { RunPanelFor, type RunPanel } from './RunPanelFor';
import { runDay, standing } from './run-words';
import { useStartedWork } from './useStartedWork';

const FILTERS: { key: TemplateRunFilter; label: string; none: string }[] = [
  { key: 'in_progress', label: 'In progress', none: 'Nothing in progress' },
  { key: 'on_time', label: 'On time', none: 'Nothing is on time' },
  { key: 'late', label: 'Late', none: 'Nothing is late' },
  { key: 'needs_date', label: 'Needs a date', none: 'Nothing needs a date' },
  { key: 'paused', label: 'Paused', none: 'Nothing is paused' },
  { key: 'finished', label: 'Finished', none: 'Nothing finished yet' },
];
/** One line per run from 48rem of its own width; stacked below that. */
const COLUMNS = '@3xl/work:grid-cols-[minmax(0,1.25fr)_minmax(0,1.25fr)_8.5rem_9.5rem_2rem]';

/**
 * Where everything started from a template (or from a group of them) stands:
 * how many are on time, late or waiting for a date, and a line each with what
 * is next and when it finishes. A number picks what the list shows.
 */
export function StartedWork({ scope, showTemplate = false, action }: {
  scope: StartedWorkScope;
  /** Several templates: each line says which one it came from. */
  showTemplate?: boolean;
  /** Starts the first one, while there is none. */
  action?: React.ReactNode;
}) {
  const [filter, setFilter] = useState<TemplateRunFilter>('in_progress');
  const [open, setOpen] = useState<{ row: TemplateRunRow; panel: RunPanel } | null>(null);
  // The counts are the same whatever the list shows.
  const { data, failed, reload } = useStartedWork(scope, 'in_progress');
  if (failed) return <EmptyState framed variant="error" title="Could not load where it is used" onRetry={reload} />;
  if (data && !data.counts.in_progress && !data.counts.finished) {
    return <EmptyState framed icon={<LayoutTemplate />} title="Not used yet" description={showTemplate ? 'Everything started from these templates shows here.' : 'Everything started from this template shows here.'} action={action} />;
  }
  const counts = data?.counts;
  const tone = (key: TemplateRunFilter) => (!counts?.[key] ? undefined : key === 'late' ? 'danger' as const : key === 'needs_date' ? 'warning' as const : undefined);
  return (
    <div className="space-y-6">
      {/* Six numbers above the list would fill a phone: there they are one menu. */}
      <Select className="sm:hidden" ariaLabel="Show" value={filter} onChange={(value) => setFilter(value as TemplateRunFilter)} options={FILTERS.map(({ key, label }) => ({ value: key, label: counts ? `${label} (${counts[key]})` : label }))} />
      <StatStrip className="max-sm:hidden" label="Work started" loading={!data} stats={FILTERS.map(({ key, label }) => ({ id: key, label, value: counts?.[key] ?? null, tone: tone(key), selected: filter === key, onSelect: () => setFilter(key) }))} />
      <Card className="@container/work overflow-hidden" bodyClassName="pb-1">
        <div className={`hidden gap-x-4 border-b border-white/[0.06] px-4 py-2.5 text-xs text-zinc-400 @3xl/work:grid lg:px-5 ${COLUMNS}`} aria-hidden="true">
          <span>Name</span><span>Next step</span><span>{filter === 'finished' ? 'Finished' : 'Finishes'}</span><span>Status</span>
        </div>
        {/* Another number starts the list again from the top. */}
        <Page key={filter} scope={scope} filter={filter} page={1} showTemplate={showTemplate} onOpen={(row, panel) => setOpen({ row, panel })} />
        {data && !data.complete && <p className="border-t border-white/[0.06] px-4 py-2.5 text-xs text-zinc-400 lg:px-5">There is more in progress than one list goes through. The newest 1,000 are counted here.</p>}
      </Card>
      {open && <RunPanelFor runId={open.row.id} name={open.row.name} panel={open.panel} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** One read of the list, and the next one under it once asked for. */
function Page({ scope, filter, page, showTemplate, onOpen }: { scope: StartedWorkScope; filter: TemplateRunFilter; page: number; showTemplate: boolean; onOpen: (row: TemplateRunRow, panel: RunPanel) => void }) {
  const [more, setMore] = useState(false);
  const { data, failed, reload } = useStartedWork(scope, filter, page);
  if (failed) return <EmptyState compact variant="error" title={page === 1 ? 'Could not load the list' : 'Could not load more'} onRetry={reload} />;
  if (!data) return <SkeletonRows label={page === 1 ? 'Loading the list' : 'Loading more'} action />;
  if (!data.rows.length && page === 1) return <EmptyState compact icon={<CircleCheck />} title={FILTERS.find(({ key }) => key === filter)!.none} />;
  const shown = (page - 1) * STARTED_WORK_PAGE + data.rows.length;
  return (
    <>
      <ul className={`divide-y divide-white/[0.06] ${page > 1 ? 'border-t border-white/[0.06]' : ''}`}>
        {data.rows.map((row) => <Row key={row.id} row={row} showTemplate={showTemplate} onOpen={(panel) => onOpen(row, panel)} />)}
      </ul>
      {more && shown < data.total ? <Page scope={scope} filter={filter} page={page + 1} showTemplate={showTemplate} onOpen={onOpen} />
        : <ShowMore shown={shown} total={data.total} step={STARTED_WORK_PAGE} noun="in the list" divider onMore={() => setMore(true)} />}
    </>
  );
}

const LINK = 'rounded transition-colors hover:text-brand-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

function Row({ row, showTemplate, onOpen }: { row: TemplateRunRow; showTemplate: boolean; onOpen: (panel: RunPanel) => void }) {
  const { team } = useApp();
  const project = `/projects/${encodeURIComponent(row.project_id)}`;
  const href = row.section ? `${project}/initiatives/${encodeURIComponent(row.section.id)}` : `${project}?tab=tasks`;
  const { next, finish } = row;
  const who = next?.assignee_ids.flatMap((id) => team.find((member) => member.id === id)?.name ?? []).join(', ') || 'Unassigned';
  const moved = !!finish.original && !!finish.date && finish.original !== finish.date;
  const { text, tone } = standing(row);
  const actions: RowAction[] = [
    ...(row.can_change_dates ? [{ label: 'Change dates', icon: <CalendarCog size={14} />, onClick: () => onOpen('dates') }] : []),
    ...(row.can_change_people ? [{ label: 'Change who does what', icon: <Users size={14} />, onClick: () => onOpen('people') }] : []),
    { label: 'History', icon: <History size={14} />, onClick: () => onOpen('history') },
  ];
  return (
    <li className={`relative grid items-start gap-x-4 gap-y-2 px-4 py-3 @3xl/work:items-center lg:px-5 ${COLUMNS}`}>
      <div className="min-w-0 pr-10 @3xl/work:pr-0">
        <Link href={href} className={`${LINK} break-words text-sm font-semibold text-white`}>{row.name}</Link>
        <p className="mt-0.5 break-words text-xs text-zinc-400">{[showTemplate ? row.template.name : null, row.project_name, `${row.steps.done} of ${row.steps.total} done`].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="min-w-0 text-sm">
        {next ? (
          <>
            <span className="sr-only">Next: </span>
            <Link href={`${project}/tasks/${encodeURIComponent(next.task_id)}`} className={`${LINK} break-words text-zinc-200`}>{next.title}</Link>
            <p className="mt-0.5 break-words text-xs text-zinc-400">{who}{next.due_date && <> · <span className={`whitespace-nowrap ${next.overdue ? 'text-red-300' : ''}`}>{next.overdue ? 'was due' : 'due'} {runDay(next.due_date)}</span></>}{next.delayed && <> · <span className="text-amber-300">delayed</span></>}</p>
          </>
        ) : <p className="text-zinc-400">{row.status === 'finished' ? 'All done' : 'Steps for other people'}</p>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @3xl/work:contents">
        <p className="min-w-0 text-sm tabular-nums text-zinc-200">
          <span className="text-zinc-400 @3xl/work:sr-only">{row.status === 'finished' ? 'Finished ' : 'Finishes '}</span>{finish.date ? runDay(finish.date) : 'No date yet'}
          {moved && <s className="ml-2 text-xs text-zinc-500 @3xl/work:ml-0 @3xl/work:block"><span className="sr-only">Planned for </span>{runDay(finish.original!)}</s>}
        </p>
        <span className="min-w-0"><Pill tone={tone}>{text}</Pill></span>
      </div>
      <div className="absolute right-3 top-2.5 @3xl/work:static @3xl/work:justify-self-end"><RowActionsMenu label={`Actions for ${row.name}`} actions={actions} /></div>
    </li>
  );
}
