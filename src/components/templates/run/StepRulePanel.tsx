'use client';

import { useMemo, useState } from 'react';
import type { DateRule } from '@/lib/template-dates';
import { countsFrom } from '@/lib/template-due';
import { blankTask, documentOf, draftOf, type Draft, type DraftSub } from '@/lib/template-editor';
import type { ChangeTemplateRunInput } from '@/lib/template-run-view';
import type { TemplateTask } from '@/lib/task-templates';
import { DelayFields, useDelayForm } from '@/components/delays/DelayFields';
import { EmptyState } from '@/components/ui/EmptyState';
import { DueControl } from '@/components/templates/editor/DueControl';
import { RunEffects } from './RunEffects';
import { RunFormPanel } from './RunFormPanel';
import { useRunSave } from './useRunSave';
import { useRunPreview, type LoadedRun } from './useTemplateRun';

/** The task itself in the draft, when it is not a step yet. */
const JOINING = 'joining';

/** The started work as the template editor's draft, each step named as its task is now. */
function runDraft(loaded: LoadedRun, joining: string | null): Draft {
  const state = loaded.state!;
  const steps = new Map(state.steps.map((step) => [step.key, step]));
  const named = <T extends { key?: string; title: string }>(item: T): T => {
    const step = item.key ? steps.get(item.key) : undefined;
    return { ...item, title: `${step?.title ?? item.title}${step?.place === 'trash' ? ' (skipped)' : ''}` };
  };
  const draft = draftOf({
    name: loaded.run.name, description: '', project_id: loaded.run.project_id, guidance: '', key_dates: state.key_date_list, roles: [], inputs: state.inputs, day_off: state.day_off, fields: [],
    items: state.items.map((item) => ({ ...named(item), subtasks: item.subtasks?.map(named) })),
  } as unknown as Parameters<typeof draftOf>[0], null);
  return joining === null ? draft : { ...draft, items: [...draft.items, { ...blankTask(new Set()), key: JOINING, title: joining }] };
}

/** The rule a step has in the draft. Days from a key date are a rule too. */
function ruleOf(draft: Draft, key: string, mainKey: string): DateRule | null {
  const find = (items: readonly TemplateTask[]) => items.flatMap((item) => [item, ...(item.subtasks ?? [])] as TemplateTask[]).find((item) => item.key === key);
  const item = find(documentOf(draft).items);
  if (!item) return null;
  return item.date_rule ?? (item.due_in_days == null ? null : { from: item.anchor ?? mainKey, calendar_days: item.due_in_days });
}

/**
 * What dates one step of started work: the template editor's own control, for
 * this work only. A task added by hand joins the plan the same way, and moves
 * with it from then on.
 */
export function StepRulePanel({ loaded, step, joining = null, reload, onClose }: {
  loaded: LoadedRun;
  /** The step's key, or the id of a task that is not one yet. */
  step: string;
  /** That task's title. */
  joining?: string | null;
  reload: () => void;
  onClose: () => void;
}) {
  const { run, state } = loaded;
  const key = joining === null ? step : JOINING;
  const [start] = useState(() => (state ? runDraft(loaded, joining) : null));
  const [draft, setDraft] = useState(start);
  const { busy, error, save, dialog } = useRunSave(run, reload);
  const mainKey = (run.key_dates.find((keyDate) => keyDate.main) ?? run.key_dates[0])?.key ?? 'start';
  const input = useMemo((): ChangeTemplateRunInput | null => {
    if (!draft || !start) return null;
    const [before, rule] = [ruleOf(start, key, mainKey), ruleOf(draft, key, mainKey)];
    return JSON.stringify(before) === JSON.stringify(rule) ? null : { date_rules: [{ step, date_rule: rule }] };
  }, [draft, start, key, step, mainKey]);
  const preview = useRunPreview(loaded, input);
  const late = !!preview.result?.late;
  const why = useDelayForm({ on: late });
  const [told, setTold] = useState(false);
  const submit = async () => {
    if (!input) return;
    if (late && why.missing) { setTold(true); return; }
    if (await save({ ...input, ...(late && why.input ? { delay: why.input } : {}), expected_revision: run.revision }, `Saved what dates ${title}`)) onClose();
  };
  const title = joining ?? run.steps.find((entry) => entry.key === step)?.title ?? 'This step';
  const index = draft?.items.findIndex((item) => item.key === key || item.subtasks.some((sub) => sub.key === key)) ?? -1;
  const parent = draft?.items[index];
  const item: DraftSub | undefined = parent?.key === key ? parent : parent?.subtasks.find((sub) => sub.key === key);
  const names = {
    source: (from: string) => (from.startsWith('date:') ? draft?.keyDates.find((keyDate) => keyDate.uid === from.slice(5))?.label : draft?.items.find((entry) => entry.key === from.slice(5))?.title) ?? 'another step',
    input: (id: string) => draft?.inputs.find((entry) => entry.uid === id)?.label ?? 'the',
  };
  const patch = (change: Partial<DraftSub>) => setDraft((current) => current && ({
    ...current, items: current.items.map((entry) => (entry.key === key ? { ...entry, ...change } : { ...entry, subtasks: entry.subtasks.map((sub) => (sub.key === key ? { ...sub, ...change } : sub)) })) as Draft['items'],
  }));
  return (
    <RunFormPanel id="run-rule-title" title="What dates it" detail={title} dirty={!!input} busy={busy} canSave={!!input && !!preview.result} saveLabel="Save" error={error} after={dialog} onClose={onClose}
      onSave={() => void submit()}>
      {draft && item ? (
        <>
          <DueControl draft={draft} step={item} index={index} blocked={parent?.key === key ? countsFrom(draft, key) : new Set()} names={names} label={title} onChange={patch} compact={parent?.key !== key} />
          {late && (
            <section aria-labelledby="run-rule-why">
              <h3 id="run-rule-why" className="mb-3 text-sm font-semibold text-white">Why is it later?</h3>
              <DelayFields form={why} run={run} disabled={busy} told={told} />
            </section>
          )}
          <section aria-labelledby="run-rule-what">
            <h3 id="run-rule-what" className="mb-3 text-sm font-semibold text-white">What changes</h3>
            {input ? <RunEffects run={run} preview={preview} /> : <p className="text-sm text-zinc-400">Only this work changes. The template stays as it is.</p>}
          </section>
        </>
      ) : <EmptyState compact title="Not available" description="Only someone who can see every step can change what dates one." />}
    </RunFormPanel>
  );
}
