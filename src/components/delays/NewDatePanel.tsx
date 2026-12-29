'use client';

import { useMemo, useState } from 'react';
import type { ChangeTemplateRunInput } from '@/lib/template-run-view';
import type { Task } from '@/lib/types';
import { taskPlace } from '@/lib/project-sections';
import { useBillingToday } from '@/lib/reads';
import { useApp } from '@/lib/store';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { RunEffects } from '@/components/templates/run/RunEffects';
import { RunFormPanel } from '@/components/templates/run/RunFormPanel';
import { runDay } from '@/components/templates/run/run-words';
import { useRunSave } from '@/components/templates/run/useRunSave';
import { useRunPreview, useTemplateRun, type LoadedRun } from '@/components/templates/run/useTemplateRun';
import { DelayFields, useDelayForm } from './DelayFields';

const TITLE = 'Set a new date';

/** A step of started work getting later, from a list: its new date (picked there already, or here), why, and what moves with it before it is saved. */
export function NewDatePanel({ task, due, onClose }: { task: Task; due?: string; onClose: () => void }) {
  const { data, failed, reload } = useTemplateRun(task.template_run_id);
  const { getProject } = useApp();
  const sections = useProjectSectionNames();
  const detail = [task.title, taskPlace(task.initiative_id ? sections.get(task.initiative_id) : null, getProject(task.project_id)?.name)].filter(Boolean).join(' · ');
  if (data?.run.steps.some((step) => step.task_id === task.id)) return <Ready task={task} detail={detail} picked={due} loaded={data} reload={reload} onClose={onClose} />;
  return (
    <RunFormPanel id="new-date-title" title={TITLE} detail={detail} dirty={false} busy={false} canSave={false} saveLabel="Save new date" error={null} onSave={() => {}} onClose={onClose}>
      {data ? <EmptyState compact title="Not part of the plan any more" description="Open the task to change its date." />
        : failed ? <EmptyState compact variant="error" title="Could not load its dates" onRetry={reload} /> : <SkeletonRows label="Loading its dates" rows={4} />}
    </RunFormPanel>
  );
}

function Ready({ task, detail, picked = '', loaded, reload, onClose }: { task: Task; detail: string; picked?: string; loaded: LoadedRun; reload: () => void; onClose: () => void }) {
  const { run } = loaded;
  const today = useBillingToday();
  const step = run.steps.find((entry) => entry.task_id === task.id)!;
  const [due, setDue] = useState(picked);
  const [told, setTold] = useState(false);
  const why = useDelayForm();
  const { busy, error, save, dialog } = useRunSave(run, reload);
  const input = useMemo((): ChangeTemplateRunInput | null => (due ? { steps: [{ step: step.key, due_date: due }] } : null), [due, step.key]);
  const preview = useRunPreview(loaded, input);
  const better = preview.problem?.code === 'day_off' ? preview.problem.suggestion : undefined;
  const late = !!preview.result?.late;
  const submit = async () => {
    if (!input || !preview.result) return;
    if (why.missing) { setTold(true); return; }
    if (await save({ ...input, ...(late && why.input ? { delay: why.input } : {}), expected_revision: run.revision }, 'New date saved')) onClose();
  };
  return (
    <RunFormPanel id="new-date-title" title={TITLE} detail={detail} dirty={!!due || why.dirty} busy={busy} canSave={!!preview.result} saveLabel="Save new date" error={error} after={dialog} onSave={() => void submit()} onClose={onClose}>
      <div className="space-y-4">
        <DateInput label="New due date" value={due} onChange={setDue} minDate={today} disabled={busy} required description={step.due_date ? `${step.due_date < today ? 'It was due' : 'Due now'} ${runDay(step.due_date)}.` : undefined} />
        {better && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-500/[0.12] px-3 py-2.5 text-sm text-amber-300">
            {runDay(due)} is a day off.
            <Button variant="secondary" onClick={() => setDue(better)}>Use {runDay(better)}</Button>
          </div>
        )}
        <DelayFields form={why} run={run} disabled={busy} told={told} />
      </div>
      <section aria-labelledby="new-date-what">
        <h3 id="new-date-what" className="mb-3 text-sm font-semibold text-white">What changes</h3>
        {input && !better ? <RunEffects run={run} preview={preview} own={new Set([step.key])} /> : <p className="text-sm text-zinc-400">Pick a new date to see what moves.</p>}
      </section>
    </RunFormPanel>
  );
}
