'use client';

import { useState } from 'react';
import { CalendarCog, Check, CornerDownRight, RotateCcw, SkipForward } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useBillingToday } from '@/lib/reads';
import type { ChangeTemplateRunInput, TemplateRunStepView } from '@/lib/template-run-view';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { Avatar } from '@/components/ui/Avatar';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { StepRulePanel } from './StepRulePanel';
import { useRunSave } from './useRunSave';
import type { LoadedRun } from './useTemplateRun';
import { count, runDay } from './run-words';

/**
 * Every step of the work a template started, the skipped ones too, and what
 * changes the plan itself: leaving a step out, putting it back, what dates
 * it. The page's task list holds the work, this holds how it hangs together.
 */
export function RunStepsPanel({ loaded, reload, onOpenTask, onClose }: { loaded: LoadedRun; reload: () => void; onOpenTask: (id: string) => void; onClose: () => void }) {
  const { run } = loaded;
  const [rule, setRule] = useState<string | null>(null);
  const { busy, error, save, dialog } = useRunSave(run, reload);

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
      { label: 'Change what dates it', icon: <CalendarCog size={14} />, onClick: () => setRule(step.key) },
      { label: 'Skip this step', icon: <SkipForward size={14} />, divider: true, onClick: () => act({ steps: [{ step: step.key, skipped: true }] }, `Skipped ${title}`) },
      ...(followed ? [{ label: 'Skip it and what follows', icon: <SkipForward size={14} />, onClick: () => act({ steps: [{ step: step.key, skipped: true, with_followers: true }] }, `Skipped ${title} and what follows`) }] : []),
    ];
  };

  // One panel at a time: what dates a step opens in this one's place.
  if (rule) return <StepRulePanel loaded={loaded} step={rule} reload={reload} onClose={() => setRule(null)} />;
  return (
    <>
      <TaskPanelShell labelledBy="run-steps-title" onClose={onClose} header={<PanelHeader id="run-steps-title" title="Steps" detail={run.name} onClose={onClose} />}>
        {error && <p role="alert" className="mx-5 mt-4 rounded-lg bg-red-500/[0.12] px-3 py-2.5 text-sm text-red-300">{error}</p>}
        <ul className="divide-y divide-white/[0.06]">
          {run.steps.map((step) => <StepRow key={step.key} step={step} actions={actionsFor(step)} busy={busy} onOpen={(id) => { onClose(); onOpenTask(id); }} />)}
        </ul>
        {run.hidden_steps > 0 && <p className="border-t border-white/[0.06] px-5 py-2.5 text-xs text-zinc-400">{count(run.hidden_steps, 'more step')} for other people.</p>}
      </TaskPanelShell>
      {dialog}
    </>
  );
}

function StepRow({ step, actions, busy, onOpen }: { step: TemplateRunStepView; actions: RowAction[]; busy: boolean; onOpen: (id: string) => void }) {
  const indent = !!step.parent;
  const { team } = useApp();
  const today = useBillingToday();
  const people = step.assignee_ids.flatMap((id) => team.find((member) => member.id === id) ?? []);
  const done = step.status === 'done';
  const gone = step.status === 'skipped' || step.status === 'moved_project';
  const overdue = step.status === 'open' && !!step.due_date && step.due_date < today;
  const date = done ? step.finished_on ?? step.due_date : step.due_date;
  const about = [
    step.status === 'moved_project' ? 'In another project now' : step.status === 'skipped' ? 'Skipped' : people.length ? people.map((member) => member.name).join(', ') : 'Unassigned',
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
