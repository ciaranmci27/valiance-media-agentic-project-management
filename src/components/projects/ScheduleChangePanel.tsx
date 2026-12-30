'use client';

import { useId, useRef, useState } from 'react';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { Button } from '@/components/ui/Button';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { clientUuid } from '@/lib/client-uuid';
import { scheduleSummary, scheduleExplanation } from '@/components/tasks/task-schedule-details';
import { MoveList } from '@/components/templates/run/RunEffects';
import { useTemplateRun } from '@/components/templates/run/useTemplateRun';
import { presentPlan, pushedByPlan, type PlanRequest, type PresentedPlan } from '@/lib/project-plan';
import { useRead } from '@/lib/query-cache';
import { useBillingToday, workspaceDaysRead } from '@/lib/reads';
import { previewChange } from '@/lib/template-run-view';
import type { Task } from '@/lib/types';

type Dates = { start_date: string | null; due_date: string | null };
export type ScheduleTarget = { task: Task; dates?: Dates };
async function send<T>(body: PlanRequest): Promise<T> {
  const response = await fetch('/api/workspace/project-schedule', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': clientUuid() },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error?.message ?? 'Could not save the schedule.');
  return json.data;
}

/** What a preview says will move, to see whether it still holds. */
const planned = ({ moves, follows, allowed }: PresentedPlan) => JSON.stringify([moves, follows ?? [], allowed]);

export function ScheduleChangePanel({ target, close }: { target: ScheduleTarget; close: () => void }) {
  const { isDemoMode } = useDemo();
  const { tasks, getProject, updateTask, refreshData } = useApp();
  const workspaceDays = useRead(isDemoMode ? workspaceDaysRead(true) : null).data?.calendar ?? null;
  const title = useId();
  const [task] = useState(target.task);
  const project = task.project_id;
  const today = useBillingToday();
  const started = useTemplateRun(isDemoMode ? task.template_run_id ?? null : null).data;
  const original = { start_date: task.start_date ?? null, due_date: task.due_date };
  const [draft, setDraft] = useState(target.dates ?? original);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<PresentedPlan & { reason: string }>();
  const [told, setTold] = useState(false);
  const [batch, setBatch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const dirty = draft.start_date !== original.start_date || draft.due_date !== original.due_date;
  const { requestClose, dialog } = useDiscardGuard(!batch && (dirty || !!reason), close, 'Your date changes have not been applied.', { links: true });
  const dismiss = () => { if (!writing.current) requestClose(); };
  const input = { project, original, change: { id: task.id, ...draft }, reason: reason.trim() };
  const missing = !!preview?.needs_reason && !input.reason;
  const reset = () => { setPreview(undefined); setError(''); };
  const demoPlan = () => {
    const state = { tasks: tasks.filter(t => t.project_id === project), calendar: getProject(project)?.schedule_calendar ?? null };
    const plan = presentPlan(state, input.change, workspaceDays);
    const moved = started?.state && draft.due_date !== original.due_date
      ? previewChange(started.run, started.state, { steps: [{ step: task.id, due_date: draft.due_date }] }, today).result.moved : [];
    const follows = moved.filter(move => move.task_id !== task.id && !!move.from && !!move.to && move.to > move.from && !plan.moves.some(entry => entry.id === move.task_id));
    return { ...plan, version: JSON.stringify(state), needs_reason: follows.length > 0 || pushedByPlan(plan.moves, task.id).length > 0, follows };
  };
  const ask = async (): Promise<PresentedPlan> => (isDemoMode ? demoPlan() : send<PresentedPlan>({ ...input, action: 'preview' }));
  async function run(action: 'preview' | 'apply' | 'undo') {
    if (writing.current) return;
    if (action === 'apply' && missing) { setTold(true); return; }
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      if (action === 'preview') {
        setPreview({ ...await ask(), reason: input.reason });
        return;
      }
      if (!preview) return;
      if (isDemoMode) {
        if (action === 'apply' && demoPlan().version !== preview.version) throw new Error('Dates changed. Preview again.');
        if (action === 'undo' && preview.moves.some(move => {
          const task = tasks.find(t => t.id === move.id);
          return !task || (task.start_date ?? null) !== move.start_date || task.due_date !== move.due_date;
        })) throw new Error('Dates changed. Review the schedule again.');
        for (const move of preview.moves) {
          await updateTask(move.id, action === 'apply' ? { start_date: move.start_date, due_date: move.due_date }
            : { start_date: move.fromStart, due_date: move.fromDue }, input.reason && action === 'apply' ? { delay: { details: input.reason } } : undefined);
        }
        if (action === 'apply') setBatch('demo');
      } else {
        if (action === 'apply') {
          // A plan is held to the reason it was worked out with, so one written since needs it worked out again.
          const now = preview.reason === input.reason ? preview : { ...await ask(), reason: input.reason };
          if (planned(now) !== planned(preview)) {
            setPreview(now);
            setError('Dates changed meanwhile. Check what moves, then apply again.');
            return;
          }
          setBatch((await send<{ batch: string }>({ ...input, action, version: now.version })).batch);
        }
        else await send({ project, action, batch });
        void refreshData(['tasks']);
      }
      if (action === 'undo') close();
    } catch (cause) {
      if (!batch) setPreview(undefined);
      setError(cause instanceof Error ? cause.message : 'Could not change dates. Try again.');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  const disabled = !!batch || busy;
  const moving = (preview?.moves.length ?? 0) + (preview?.follows?.length ?? 0);
  return (
    <TaskPanelShell labelledBy={title} onClose={dismiss} after={dialog}
      header={<PanelHeader id={title} title={batch ? 'Dates updated' : 'Plan a date change'} detail={task.title} onClose={dismiss} />}
      footer={<div className="flex justify-end gap-3 border-t border-white/[0.08] p-4">
        {batch ? <>
          <Button variant="secondary" disabled={busy} onClick={() => void run('undo')}>Undo</Button>
          <Button disabled={busy} onClick={dismiss}>Done</Button>
        </> : preview ? <>
          <Button variant="secondary" disabled={busy} onClick={reset}>Edit dates</Button>
          <Button disabled={busy || !preview.allowed} onClick={() => void run('apply')}>
            {busy ? 'Saving' : 'Apply to ' + moving + (moving === 1 ? ' task' : ' tasks')}
          </Button>
        </> : <Button disabled={busy || !dirty} onClick={() => void run('preview')}>{busy ? 'Checking' : 'Preview impact'}</Button>}
      </div>}>
      <div className="space-y-5 p-5">
        {!batch && <>
          <p className="text-sm text-zinc-400">Check dependent tasks before saving. To log a delay without changing dates, use the task’s schedule.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <DateInput clearable disabled={disabled} label="Start" value={draft.start_date ?? ''} onChange={value => { reset(); setDraft({ ...draft, start_date: value || null }); }} />
            <DateInput clearable disabled={disabled} label="Due" value={draft.due_date ?? ''} onChange={value => { reset(); setDraft({ ...draft, due_date: value || null }); }} />
          </div>
          <Textarea label={preview?.needs_reason ? 'Why do other tasks move later?' : 'Reason'} required={!!preview?.needs_reason} disabled={disabled} maxLength={1000} value={reason} onChange={setReason}
            description={preview?.needs_reason ? undefined : 'Needed only when other tasks move later.'} error={told && missing ? 'Say why other tasks move later.' : undefined} />
        </>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {preview && <div aria-live="polite" className="space-y-3 text-sm">
          <p className="text-zinc-400">{{ warn: preview.follows?.length ? 'Warn only. Other dependent dates stay in place.' : 'Warn only. Dependent dates stay in place.', consume: 'Use available time before moving dependent work.', preserve: 'Keep planned gaps between tasks.' }[preview.policy]}</p>
          {!batch && preview.conflicts.map(({ id, title, reason }, index) => <p key={id + index} className="text-amber-300"><strong>{title}</strong> · {scheduleExplanation(reason)}</p>)}
          {preview.moves.map(move => <div key={move.id} className="space-y-1 border-t border-white/[0.08] pt-3">
            <p className="font-medium text-white">{move.title}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-zinc-400">Before</dt>
              <dd>{scheduleSummary({ start_date: move.fromStart, due_date: move.fromDue })}</dd>
              <dt className="text-zinc-400">{batch ? 'Now' : 'Proposed'}</dt>
              <dd>{scheduleSummary(move)}</dd>
            </dl>
            <p className="text-xs text-zinc-400">{scheduleExplanation(move.reason)}</p>
          </div>)}
          {!!preview.follows?.length && <div className="space-y-2 border-t border-white/[0.08] pt-3">
            <p className="font-medium text-white">By the template they came from</p>
            <MoveList moves={preview.follows} />
          </div>}
        </div>}
      </div>
    </TaskPanelShell>
  );
}
