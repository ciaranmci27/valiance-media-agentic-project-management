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
import { presentPlan, type PlanRequest, type PresentedPlan } from '@/lib/project-plan';
import { useRead } from '@/lib/query-cache';
import { workspaceDaysRead } from '@/lib/reads';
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

export function ScheduleChangePanel({ target, close }: { target: ScheduleTarget; close: () => void }) {
  const { isDemoMode } = useDemo();
  const { tasks, getProject, updateTask, refreshData } = useApp();
  const workspaceDays = useRead(isDemoMode ? workspaceDaysRead(true) : null).data?.calendar ?? null;
  const title = useId();
  const [task] = useState(target.task);
  const project = task.project_id;
  const original = { start_date: task.start_date ?? null, due_date: task.due_date };
  const [draft, setDraft] = useState(target.dates ?? original);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<PresentedPlan>();
  const [batch, setBatch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const dirty = draft.start_date !== original.start_date || draft.due_date !== original.due_date;
  const { requestClose, dialog } = useDiscardGuard(!batch && (dirty || !!reason), close, 'Your date changes have not been applied.', { links: true });
  const dismiss = () => { if (!writing.current) requestClose(); };
  const input = { project, original, change: { id: task.id, ...draft }, reason };
  const reset = () => { setPreview(undefined); setError(''); };
  const demoPlan = () => {
    const state = { tasks: tasks.filter(t => t.project_id === project), calendar: getProject(project)?.schedule_calendar ?? null };
    return { ...presentPlan(state, input.change, workspaceDays), version: JSON.stringify(state) };
  };
  async function run(action: 'preview' | 'apply' | 'undo') {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      if (action === 'preview') {
        setPreview(isDemoMode ? demoPlan() : await send<PresentedPlan>({ ...input, action }));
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
            : { start_date: move.fromStart, due_date: move.fromDue });
        }
        if (action === 'apply') setBatch('demo');
      } else {
        if (action === 'apply') setBatch((await send<{ batch: string }>({ ...input, action, version: preview.version })).batch);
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
            {busy ? 'Saving…' : 'Apply to ' + preview.moves.length + (preview.moves.length === 1 ? ' task' : ' tasks')}
          </Button>
        </> : <Button disabled={busy || !dirty} onClick={() => void run('preview')}>{busy ? 'Checking…' : 'Preview impact'}</Button>}
      </div>}>
      <div className="space-y-5 p-5">
        {!batch && <>
          <p className="text-sm text-zinc-400">Check dependent tasks before saving. To log a delay without changing dates, use the task’s schedule.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <DateInput clearable disabled={disabled} label="Start" value={draft.start_date ?? ''} onChange={value => { reset(); setDraft({ ...draft, start_date: value || null }); }} />
            <DateInput clearable disabled={disabled} label="Due" value={draft.due_date ?? ''} onChange={value => { reset(); setDraft({ ...draft, due_date: value || null }); }} />
          </div>
          <Textarea label="Reason (optional)" disabled={disabled} maxLength={1000} value={reason} onChange={value => { reset(); setReason(value); }} />
        </>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {preview && <div aria-live="polite" className="space-y-3 text-sm">
          <p className="text-zinc-400">{{ warn: 'Warn only. Dependent dates stay in place.', consume: 'Use available time before moving dependent work.', preserve: 'Keep planned gaps between tasks.' }[preview.policy]}</p>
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
        </div>}
      </div>
    </TaskPanelShell>
  );
}
