'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CalendarCog, Check, ChevronDown, CornerDownRight, History, ListChecks, RotateCcw, SkipForward, Users } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useBillingToday } from '@/lib/reads';
import { upNext } from '@/lib/template-run-list';
import type { ChangeTemplateRunInput, TemplateRunStepView } from '@/lib/template-run-view';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { useRunSave } from './useRunSave';
import { useTemplateRun, type LoadedRun } from './useTemplateRun';
import { RunDatesPanel } from './RunDatesPanel';
import { RunHistoryPanel } from './RunHistoryPanel';
import { RunPeoplePanel } from './RunPeoplePanel';
import { StepRulePanel } from './StepRulePanel';
import { count, lateness, runDay, whyToUpdate } from './run-words';

type Open = { panel: 'dates'; update?: boolean } | { panel: 'people' } | { panel: 'history' } | { panel: 'rule'; step: string };
const NEXT_SHOWN = 3;

/**
 * Where the work a template started stands, on its section's page: when it
 * finishes and what it was planned for, what is next, and every step behind
 * one press. Changing its dates and people, leaving a step out and its
 * history are here too.
 */
export function RunCard({ runId, onOpenTask }: { runId: string; onOpenTask: (id: string) => void }) {
  const { data, failed, reload } = useTemplateRun(runId);
  if (failed) return <EmptyState framed compact variant="error" title="Could not load the plan" onRetry={reload} />;
  if (!data) return <Card title="Plan" icon={<ListChecks />}><SkeletonRows label="Loading the plan" rows={2} /></Card>;
  return <Loaded loaded={data} reload={reload} onOpenTask={onOpenTask} />;
}

function Loaded({ loaded, reload, onOpenTask }: { loaded: LoadedRun; reload: () => void; onOpenTask: (id: string) => void }) {
  const { run } = loaded;
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);
  const { busy, error, save, dialog } = useRunSave(run, reload);
  const next = upNext(run);
  const shown = all ? run.steps : next.slice(0, NEXT_SHOWN);
  const late = lateness(run.finish.days_late);
  const finished = run.steps.every((step) => step.status !== 'open');
  const moved = !!run.finish.original && run.finish.original !== run.finish.date;
  const history = run.can.change || run.finish.original !== null;

  /** One press, told where it was made, with Undo. */
  const act = (input: ChangeTemplateRunInput, words: string) => void save(input, words);

  const actionsFor = (step: TemplateRunStepView): RowAction[] => {
    const title = step.title ?? 'The step';
    if (!run.can.change || step.status === 'moved_project') return [];
    if (step.status === 'skipped') return [{ label: 'Put back', icon: <RotateCcw size={14} />, onClick: () => act({ steps: [{ step: step.key, skipped: false }] }, `Put back ${title}`) }];
    if (step.status !== 'open') return [];
    const followed = run.steps.some((other) => other.status === 'open' && (other.date_rule?.from === step.key || other.date_rule?.not_before?.some((limit) => limit.from === step.key)));
    return [
      ...(step.dated_by === 'hand' && step.rule_date ? [{ label: 'Follow the template', description: `Due ${runDay(step.rule_date)}`, icon: <RotateCcw size={14} />, onClick: () => act({ follow_again: [step.key] }, `${title} follows the template`) }] : []),
      { label: 'Change what dates it', icon: <CalendarCog size={14} />, onClick: () => setOpen({ panel: 'rule', step: step.key }) },
      { label: 'Skip this step', icon: <SkipForward size={14} />, divider: true, onClick: () => act({ steps: [{ step: step.key, skipped: true }] }, `Skipped ${title}`) },
      ...(followed ? [{ label: 'Skip it and what follows', icon: <SkipForward size={14} />, onClick: () => act({ steps: [{ step: step.key, skipped: true, with_followers: true }] }, `Skipped ${title} and what follows`) }] : []),
    ];
  };

  const menu: RowAction[] = [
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
        action={(run.can.dates || menu.length > 0) && (
          <>
            {run.can.dates && !finished && <Button variant="secondary" icon={<CalendarCog size={14} aria-hidden="true" />} onClick={() => setOpen({ panel: 'dates' })}>Change dates</Button>}
            {menu.length > 0 && <RowActionsMenu label="Plan actions" actions={menu} />}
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

        {error && <p role="alert" className="mx-4 mb-4 rounded-lg bg-red-500/[0.12] px-3 py-2.5 text-sm text-red-300 lg:mx-5">{error}</p>}
        {!all && !finished && <p className="px-4 pb-1 text-xs font-medium text-zinc-400 lg:px-5">{next.some((step) => step.ready) ? 'Up next' : 'Waiting'}</p>}
        {shown.length > 0 && !(finished && !all) && (
          <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
            {shown.map((step) => <StepRow key={step.key} step={step} actions={actionsFor(step)} indent={all && !!step.parent} under={all || !step.parent ? null : run.steps.find((other) => other.key === step.parent)?.title ?? null} busy={busy} onOpen={onOpenTask} />)}
          </ul>
        )}
        {(run.steps.length > shown.length || all) && (
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)}
            className="flex w-full items-center justify-center gap-1.5 border-t border-white/[0.06] px-4 py-2.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-white/[0.03] hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500">
            {all ? 'Show less' : `All ${count(run.steps.length, 'step')}`}
            <ChevronDown size={14} className={`transition-transform ${all ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
        )}
        {run.hidden_steps > 0 && <p className="border-t border-white/[0.06] px-4 py-2.5 text-xs text-zinc-400 lg:px-5">{count(run.hidden_steps, 'more step')} for other people.</p>}
      </Card>
      {dialog}
      {open?.panel === 'dates' && <RunDatesPanel loaded={loaded} update={open.update} reload={reload} onClose={() => setOpen(null)} />}
      {open?.panel === 'people' && <RunPeoplePanel loaded={loaded} reload={reload} onClose={() => setOpen(null)} />}
      {open?.panel === 'history' && <RunHistoryPanel run={run} onClose={() => setOpen(null)} />}
      {open?.panel === 'rule' && <StepRulePanel loaded={loaded} step={open.step} reload={reload} onClose={() => setOpen(null)} />}
    </>
  );
}

function StepRow({ step, actions, indent, under, busy, onOpen }: { step: TemplateRunStepView; actions: RowAction[]; indent: boolean; /** The step it is part of, when that is not above it. */ under: string | null; busy: boolean; onOpen: (id: string) => void }) {
  const { team } = useApp();
  const today = useBillingToday();
  const people = step.assignee_ids.flatMap((id) => team.find((member) => member.id === id) ?? []);
  const done = step.status === 'done';
  const gone = step.status === 'skipped' || step.status === 'moved_project';
  const overdue = step.status === 'open' && !!step.due_date && step.due_date < today;
  const date = done ? step.finished_on ?? step.due_date : step.due_date;
  const about = [
    step.status === 'moved_project' ? 'In another project now' : step.status === 'skipped' ? 'Skipped' : people.length ? people.map((member) => member.name).join(', ') : 'Unassigned',
    under,
    step.status === 'open' && step.dated_by === 'hand' ? 'date set by hand' : null,
    step.status === 'open' && step.dated_by === 'fixed' ? 'fixed date' : null,
  ].filter(Boolean).join(' · ');
  const body = (
    <>
      <span className={`flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full border ${done ? 'border-emerald-500/40 bg-emerald-500/[0.14] text-emerald-300' : 'border-white/[0.14]'}`} aria-hidden="true">{done && <Check size={12} />}</span>
      <span className="min-w-0 flex-1">
        <span className={`block break-words text-sm ${gone ? 'text-zinc-500 line-through' : done ? 'text-zinc-400' : 'font-medium text-zinc-100'}`}>{step.title ?? 'A step'}{done && <span className="sr-only"> (finished)</span>}</span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-zinc-400">
          {!gone && people[0] && <Avatar name={people[0].name} src={people[0].avatar || undefined} size="xs" />}
          <span className="min-w-0 break-words">{about}</span>
        </span>
      </span>
      {!gone && (
        <span className={`flex-shrink-0 text-right text-xs tabular-nums ${overdue ? 'text-red-300' : done ? 'text-zinc-500' : 'text-zinc-300'}`}>
          {date ? runDay(date) : 'No date'}{overdue && <span className="block">Overdue</span>}{step.delayed && <span className="block text-amber-300">Delayed</span>}
        </span>
      )}
    </>
  );
  const row = `flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left lg:pl-5 ${indent ? 'pl-10 lg:pl-11' : ''}`;
  return (
    <li className="flex items-center">
      {step.task_id && step.status !== 'skipped'
        ? <button type="button" onClick={() => onOpen(step.task_id!)} className={`${row} transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500`}>{indent && <CornerDownRight size={13} className="-ml-5 flex-shrink-0 text-zinc-500" aria-hidden="true" />}{body}</button>
        : <div className={row}>{body}</div>}
      <span className="flex w-11 flex-shrink-0 justify-center pr-2" inert={busy}>{actions.length > 0 && <RowActionsMenu label={`Actions for ${step.title ?? 'this step'}`} actions={actions} />}</span>
    </li>
  );
}
