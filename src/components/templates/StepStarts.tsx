'use client';

import type { RunTaskTemplateInput, TemplateTask } from '@/lib/task-templates';
import { filledTitle, type TemplateRunPreview } from '@/lib/template-ui';
import { Button } from '@/components/ui/Button';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Select } from '@/components/ui/inputs/Select';
import { runDay } from './run/run-words';

export type StartChoices = Record<string, { as: 'done'; on: string } | { as: 'skipped' }>;

export const startsToSend = (starts: StartChoices): NonNullable<RunTaskTemplateInput['steps']> =>
  Object.entries(starts).map(([step, start]) => (start.as === 'done' ? { step, finished_on: start.on } : { step, skipped: true }));

const CHOICES = [{ value: 'todo', label: 'To do' }, { value: 'done', label: 'Already done' }, { value: 'skipped', label: 'Leave out' }];

/** Work already under way: what is done and when, and what this one does without. What follows a finished step counts from the day it was finished. */
export function StepStarts({ items, names, starts, today, onChange, errorOf }: {
  items: readonly TemplateTask[];
  /** What the titles' fill-ins read as. */
  names: Readonly<Record<string, string>>;
  starts: StartChoices;
  today: string;
  onChange: (starts: StartChoices) => void;
  errorOf: (key: string) => string | undefined;
}) {
  const steps = items.flatMap((item) => [{ key: item.key as string, title: filledTitle(item.title, names), parent: null as string | null }, ...(item.subtasks ?? []).map((sub) => ({ key: sub.key as string, title: filledTitle(sub.title, names), parent: item.key as string }))]);
  const set = (key: string, value: string) => {
    const next = { ...starts };
    delete next[key];
    if (value === 'done') next[key] = { as: 'done', on: today };
    if (value === 'skipped') {
      next[key] = { as: 'skipped' };
      // Its subtasks go with it.
      for (const step of steps) if (step.parent === key) delete next[step.key];
    }
    onChange(next);
  };
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-zinc-200">Steps already done or not needed</legend>
      <ul className="divide-y divide-white/[0.06] rounded-lg bg-white/[0.03]">
        {steps.map((step) => {
          const start = starts[step.key];
          const gone = !!step.parent && starts[step.parent]?.as === 'skipped';
          return (
            <li key={step.key} className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 ${step.parent ? 'pl-7' : ''}`}>
              <span className={`min-w-40 flex-1 break-words text-sm ${gone || start?.as === 'skipped' ? 'text-zinc-500 line-through' : 'text-zinc-200'}`}>{step.title}</span>
              {!gone && <Select ariaLabel={`${step.title}: how it starts`} className="w-36 sm:w-44" value={start?.as ?? 'todo'} options={CHOICES} onChange={(value) => set(step.key, value)} />}
              {start?.as === 'done' && (
                <div className="flex w-full items-start gap-3">
                  <span aria-hidden="true" className="flex h-9 flex-1 items-center text-sm text-zinc-400">Finished on</span>
                  <DateInput ariaLabel={`${step.title}: finished on`} className="w-44" value={start.on} maxDate={today} onChange={(on) => onChange({ ...starts, [step.key]: { as: 'done', on } })} error={errorOf(step.key)} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

/** Whether it can finish by the day it must, and the last day it could start. */
export function LatestStart({ preview, failed, today, finishBy, onUse }: { preview: TemplateRunPreview | null; failed: boolean; today: string; finishBy: string; onUse: (date: string) => void }) {
  if (failed) return null;
  if (!preview) return <p role="status" className="mt-1.5 text-xs text-zinc-400">Working it out</p>;
  const latest = preview.latest_start;
  if (!preview.finish || !latest) return null;
  const late = preview.finish > finishBy;
  const start = latest.start;
  return (
    <div role="status" className={`mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-xs ${late ? 'bg-amber-500/[0.12] text-amber-300' : 'bg-white/[0.04] text-zinc-300'}`}>
      <span className="min-w-0">
        Finishes {runDay(preview.finish)}{late ? ', after that day.' : '.'}{' '}
        {!start ? 'No start date would get it done by then.' : start < today ? `It had to start by ${runDay(start)}.` : `The latest start is ${runDay(start)}.`}
      </span>
      {late && start && start >= today && <Button variant="secondary" onClick={() => onUse(start)}>Start {runDay(start)}</Button>}
    </div>
  );
}
