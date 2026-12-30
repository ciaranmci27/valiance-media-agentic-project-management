'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CalendarCog, History, ListChecks, Users } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { useTemplateRun, type LoadedRun } from './useTemplateRun';
import { RunDatesPanel } from './RunDatesPanel';
import { RunHistoryPanel } from './RunHistoryPanel';
import { RunPeoplePanel } from './RunPeoplePanel';
import { RunStepsPanel } from './RunStepsPanel';
import { count, lateness, runDay, whyToUpdate } from './run-words';

type Open = { panel: 'dates'; update?: boolean } | { panel: 'people' } | { panel: 'history' } | { panel: 'steps' };

/**
 * The plan behind work a template started, on its section's page: when it
 * finishes, what it was planned for and its key dates. The tasks themselves
 * and how many are done are on the page already, so they are not repeated.
 * Changing dates and people, the steps and the history open from here.
 */
export function RunCard({ runId, onOpenTask }: { runId: string; onOpenTask: (id: string) => void }) {
  const { data, failed, reload } = useTemplateRun(runId);
  if (failed) return <EmptyState framed compact variant="error" title="Could not load the plan" onRetry={reload} />;
  if (!data) return <Card title="Plan" icon={<ListChecks />}><SkeletonRows label="Loading the plan" rows={1} /></Card>;
  return <Loaded loaded={data} reload={reload} onOpenTask={onOpenTask} />;
}

function Loaded({ loaded, reload, onOpenTask }: { loaded: LoadedRun; reload: () => void; onOpenTask: (id: string) => void }) {
  const { run } = loaded;
  const [open, setOpen] = useState<Open | null>(null);
  const late = lateness(run.finish.days_late);
  const finished = run.steps.every((step) => step.status !== 'open');
  const moved = !!run.finish.original && run.finish.original !== run.finish.date;
  const history = run.can.change || run.finish.original !== null;

  const menu: RowAction[] = [
    { label: 'Steps', icon: <ListChecks size={14} />, onClick: () => setOpen({ panel: 'steps' }) },
    ...(run.can.change && run.roles.length ? [{ label: 'Change who does what', icon: <Users size={14} />, onClick: () => setOpen({ panel: 'people' }) }] : []),
    ...(history ? [{ label: 'History', icon: <History size={14} />, onClick: () => setOpen({ panel: 'history' }) }] : []),
  ];

  return (
    <>
      <Card
        id="run-plan"
        title="Plan"
        icon={<ListChecks />}
        description={<>From <Link href={`/templates/${encodeURIComponent(run.template.id)}`} className="rounded font-medium text-zinc-300 hover:text-brand-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{run.template.name}</Link></>}
        action={(
          <>
            {run.can.dates && !finished && <Button variant="secondary" icon={<CalendarCog size={14} aria-hidden="true" />} onClick={() => setOpen({ panel: 'dates' })}>Change dates</Button>}
            <RowActionsMenu label="Plan actions" actions={menu} />
          </>
        )}
        className="overflow-hidden"
        bodyClassName="pb-1"
      >
        <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-2 px-4 pb-4 text-sm lg:px-5">
          {run.finish.date && (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <dt className="text-zinc-400">{finished ? 'Finished' : 'Finishes'}</dt>
              <dd className="flex flex-wrap items-baseline gap-x-2 gap-y-1 font-semibold text-white">
                {moved && <s className="font-normal text-zinc-500"><span className="sr-only">Planned for </span>{runDay(run.finish.original!)}</s>}
                {runDay(run.finish.date)}
                {late && <Pill tone={late.tone}>{late.text}</Pill>}
              </dd>
            </div>
          )}
          {run.key_dates.filter((keyDate) => keyDate.date && (run.key_dates.length > 1 || keyDate.date !== run.finish.date)).map((keyDate) => (
            <div key={keyDate.key} className="flex items-baseline gap-2"><dt className="text-zinc-400">{keyDate.label}</dt><dd className="text-zinc-200">{runDay(keyDate.date!)}</dd></div>
          ))}
        </dl>

        {run.dates_to_update.length > 0 && (
          <div role="status" className="mx-4 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-500/[0.12] px-3 py-2.5 lg:mx-5">
            <p className="min-w-0 text-sm text-amber-300">
              {count(run.dates_to_update.length, 'date')} to update{`. ${whyToUpdate(run)}`}
              {!run.can.accept && run.owner?.name && <span className="block text-xs">{run.owner.name} can update {run.dates_to_update.length === 1 ? 'it' : 'them'}.</span>}
            </p>
            {run.can.accept && <Button variant="secondary" onClick={() => setOpen({ panel: 'dates', update: true })}>Review dates</Button>}
          </div>
        )}

      </Card>
      {open?.panel === 'dates' && <RunDatesPanel loaded={loaded} update={open.update} reload={reload} onClose={() => setOpen(null)} />}
      {open?.panel === 'people' && <RunPeoplePanel loaded={loaded} reload={reload} onClose={() => setOpen(null)} />}
      {open?.panel === 'history' && <RunHistoryPanel run={run} onClose={() => setOpen(null)} />}
      {open?.panel === 'steps' && <RunStepsPanel loaded={loaded} reload={reload} onOpenTask={onOpenTask} onClose={() => setOpen(null)} />}
    </>
  );
}

