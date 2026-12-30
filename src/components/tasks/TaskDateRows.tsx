'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { Calendar, CalendarCheck, Milestone } from 'lucide-react';
import { useApp } from '@/lib/store';
import { delayReasonsRead, useBillingToday } from '@/lib/reads';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { previewChange, type ChangeTemplateRunInput } from '@/lib/template-run-view';
import type { Task } from '@/lib/types';
import { Button } from '@/components/ui/Button';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { DelayFields, useChangeReason } from '@/components/delays/DelayFields';
import { RunEffects } from '@/components/templates/run/RunEffects';
import { StepRulePanel } from '@/components/templates/run/StepRulePanel';
import { runDay } from '@/components/templates/run/run-words';
import { useRunSave } from '@/components/templates/run/useRunSave';
import { useRunPreview, useTemplateRun, type LoadedRun } from '@/components/templates/run/useTemplateRun';
import { DetailRow, INLINE_DATE_CLASS } from './TaskFields';

type Field = 'due_date' | 'finished_on';
type StepView = LoadedRun['run']['steps'][number];

/**
 * A task's due date, and once it is done the day it was finished. A step of
 * work started from a template also says what dates it, and a new date shows
 * what moves with it, and asks why when others get later, before anything is
 * saved. A date that moves nothing else is saved at once.
 * onPending says while a picked date waits to be saved, for the panel to ask
 * before it closes.
 */
export function TaskDateRows({ task, canEdit, overdue, onPending }: { task: Task; canEdit: boolean; overdue: boolean; onPending?: (pending: boolean) => void }) {
  const { tasks, updateTask } = useApp();
  const today = useBillingToday();
  // A task added by hand beside started work can be dated from it.
  const beside = task.template_run_id || task.parent_task_id || !task.initiative_id ? null
    : tasks.find((other) => other.initiative_id === task.initiative_id && other.template_run_id)?.template_run_id ?? null;
  const { data: loaded, reload } = useTemplateRun(task.template_run_id ?? beside);
  const step = task.template_run_id ? loaded?.run.steps.find((entry) => entry.task_id === task.id) : undefined;
  const { isDemoMode } = useDemo();
  const asksEveryTime = useRead(step ? delayReasonsRead(isDemoMode) : null).data?.settings.reason_required ?? false;
  const [pending, setPendingState] = useState<{ field: Field; value: string } | null>(null);
  const setPending = (next: { field: Field; value: string } | null) => { setPendingState(next); onPending?.(!!next); };
  const [ruling, setRuling] = useState(false);
  // Another task opened: nothing waits any more.
  const forget = useEffectEvent(() => onPending?.(false));
  useEffect(() => () => forget(), []);

  const change = (field: Field, value: string): ChangeTemplateRunInput => ({ steps: [field === 'due_date' ? { step: step!.key, due_date: value || null } : { step: step!.key, finished_on: value }] });
  const pick = (field: Field, value: string) => {
    if (value === ((task[field] ?? '') as string).slice(0, 10)) { setPending(null); return; }
    const mayAsk = !!step && !!loaded && (loaded.run.can.change || loaded.run.can.steps.includes(step.key));
    if (mayAsk && loaded.state) {
      // Nothing else moves, nothing is out of order and nobody has to say why: it is only this task's date.
      const { result, problem } = previewChange(loaded.run, loaded.state, change(field, value), today);
      if (!problem && !(result.late && asksEveryTime) && !result.waiting.length && !result.date_warnings.some((warning) => !warning.existing) && !result.moved.some((move) => move.step !== step.key)) { setPending(null); void updateTask(task.id, { [field]: value || null }); return; }
    }
    if (mayAsk) setPending({ field, value });
    else void updateTask(task.id, { [field]: value || null });
  };
  const shown = (field: Field) => (pending?.field === field ? pending.value : ((task[field] ?? '') as string).slice(0, 10));
  const effects = (field: Field) => pending?.field === field && step && loaded && (
    <PendingDate key={field} loaded={loaded} step={step} input={change(field, pending.value)} field={field} reload={reload}
      onPick={(value) => pick(field, value)} onClose={() => setPending(null)} />
  );
  const mayRule = canEdit && !!loaded?.run.can.change && task.status !== 'done' && (step ? step.status === 'open' : !task.template_run_id && !!loaded.state);

  return (
    <>
      <DetailRow icon={Calendar} label="Due">
        {canEdit ? (
          <div className="flex min-w-0 items-center gap-2">
            <DateInput value={shown('due_date')} onChange={(value) => pick('due_date', value)} placeholder="Not set" ariaLabel="Due date" clearable
              inputClassName={`${INLINE_DATE_CLASS} ${overdue ? '!text-red-300' : ''}`} />
            {overdue && <span className="text-xs font-medium text-red-300">Overdue</span>}
          </div>
        ) : task.due_date ? <span className={overdue ? 'text-red-300' : 'text-zinc-200'}>{runDay(task.due_date)}{overdue && ' (overdue)'}</span> : <span className="text-zinc-500">Not set</span>}
      </DetailRow>
      {effects('due_date')}
      {task.status === 'done' && task.finished_on !== undefined && (
        <>
          <DetailRow icon={CalendarCheck} label="Finished on">
            {canEdit
              ? <DateInput value={shown('finished_on')} onChange={(value) => { if (value) pick('finished_on', value); }} maxDate={today} placeholder="Add the day" ariaLabel="Finished on" inputClassName={INLINE_DATE_CLASS} />
              : <span className={task.finished_on ? 'text-zinc-200' : 'text-zinc-500'}>{task.finished_on ? runDay(task.finished_on) : 'Not known'}</span>}
          </DetailRow>
          {effects('finished_on')}
        </>
      )}
      {loaded && task.status !== 'done' && (step ? step.dated_from || mayRule : mayRule) && (
        <DetailRow icon={Milestone} label="Dated from">
          <DatedFrom step={step} loaded={loaded} mayRule={mayRule} reload={reload} onRule={() => setRuling(true)} />
        </DetailRow>
      )}
      {ruling && loaded && <StepRulePanel loaded={loaded} step={step?.key ?? task.id} joining={step ? null : task.title} reload={reload} onClose={() => setRuling(false)} />}
    </>
  );
}

function DatedFrom({ step, loaded, mayRule, reload, onRule }: { step: StepView | undefined; loaded: LoadedRun; mayRule: boolean; reload: () => void; onRule: () => void }) {
  const { busy, error, save, dialog } = useRunSave(loaded.run, reload);
  const words = step?.dated_from;
  const byHand = step?.dated_by === 'hand' && !!step.rule_date;
  return (
    <div className="min-w-0 py-1">
      {mayRule ? (
        <button type="button" onClick={onRule} aria-label={words ? `Dated from: ${words}. Change` : 'Date it from another step'}
          className="-mx-1.5 max-w-full break-words rounded-md px-1.5 text-left text-zinc-200 transition-colors hover:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          {words ?? <span className="text-zinc-500">Not set</span>}
        </button>
      ) : <span className="break-words text-zinc-200">{words}</span>}
      {byHand && (
        <p className="mt-0.5 text-xs text-zinc-400">
          Set by hand. The template says {runDay(step.rule_date!)}.{' '}
          {mayRule && <button type="button" disabled={busy} onClick={() => void save({ follow_again: [step.key] }, 'Follows the template again')} className="rounded font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Use that date</button>}
        </p>
      )}
      {step?.dated_by === 'fixed' && <p className="mt-0.5 text-xs text-zinc-400">Its date is fixed, so it stays.</p>}
      {error && <p role="alert" className="mt-0.5 text-xs text-red-300">{error}</p>}
      {dialog}
    </div>
  );
}

/** A new date before it is saved: what moves with it, or the working day to use instead. */
function PendingDate({ loaded, step, input, field, reload, onPick, onClose }: {
  loaded: LoadedRun; step: StepView; input: ChangeTemplateRunInput; field: Field; reload: () => void; onPick: (value: string) => void; onClose: () => void;
}) {
  const preview = useRunPreview(loaded, input);
  const { busy, error, save, dialog } = useRunSave(loaded.run, reload);
  const why = useChangeReason(preview.result);
  // What was refused was the date it was saved with, not the one picked since.
  const [tried, setTried] = useState<string | null>(null);
  const picked = JSON.stringify(input);
  const better = preview.problem?.code === 'day_off' ? preview.problem.suggestion : undefined;
  const submit = async () => {
    if (!why.ready()) return;
    setTried(picked);
    if (await save({ ...input, ...why.delay, expected_revision: loaded.run.revision }, field === 'due_date' ? 'New date saved' : 'Finish saved')) onClose();
  };
  return (
    <>
      <dt className="sr-only">What changes</dt>
      <dd className="col-span-full min-w-0 space-y-4 rounded-lg bg-white/[0.03] p-4">
        {better
          ? <p role="status" className="text-sm text-amber-300">{runDay(input.steps![0].due_date!)} is a day off.</p>
          : (
            <>
              {(why.asks || (why.form.dirty && !preview.result && !preview.problem)) && (
                <div role="group" aria-labelledby={`why-${field}`}>
                  <p id={`why-${field}`} className="mb-3 text-sm font-semibold text-white">Why is it later?</p>
                  <DelayFields form={why.form} run={loaded.run} disabled={busy} told={why.told} />
                </div>
              )}
              <RunEffects run={loaded.run} preview={preview} own={new Set([step.key])} />
            </>
          )}
        {error && tried === picked && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {better ? <Button onClick={() => onPick(better)}>Use {runDay(better)}</Button>
            : <Button disabled={busy || !preview.result} onClick={() => void submit()}>{busy ? 'Saving' : preview.result?.moved.some((move) => move.step !== step.key) ? 'Save new dates' : 'Save'}</Button>}
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        </div>
        {dialog}
      </dd>
    </>
  );
}
