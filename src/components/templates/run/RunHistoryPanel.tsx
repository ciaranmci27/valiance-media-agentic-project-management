'use client';

import { useState } from 'react';
import { History } from 'lucide-react';
import { useDemo } from '@/lib/demo-context';
import { demoProjectSectionTemplateRuns } from '@/lib/demo-data';
import { setReadData, useRead } from '@/lib/query-cache';
import { RUN_HISTORY_PAGE, templateRunHistoryRead } from '@/lib/reads';
import { useApp } from '@/lib/store';
import { demoRunHistory } from '@/lib/template-run-demo';
import type { TaskDelay } from '@/lib/task-delays';
import type { TemplateRunHistoryEntry, TemplateRunView } from '@/lib/template-run-view';
import { formatDateTime } from '@/lib/time-format';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { ShowMore } from '@/components/ui/ShowMore';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { toast } from '@/components/ui/Toast';
import { DelayDialog } from '@/components/delays/DelayDialog';
import { DelayNote } from '@/components/delays/DelayNote';
import { DateChange } from './RunEffects';
import { count } from './run-words';

/** What a refused save says beside its button. */
const sayWhy = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Could not save this. Try again.');

/** Every change to started work, newest first, and Undo on the last one. */
export function RunHistoryPanel({ run, onClose }: { run: TemplateRunView; onClose: () => void }) {
  return (
    <TaskPanelShell labelledBy="run-history-title" onClose={onClose} header={<PanelHeader id="run-history-title" title="History" detail={run.name} onClose={onClose} />}>
      <Page run={run} page={1} />
    </TaskPanelShell>
  );
}

function Page({ run, page }: { run: TemplateRunView; page: number }) {
  const { isDemoMode } = useDemo();
  const [more, setMore] = useState(false);
  const read = useRead(isDemoMode ? null : templateRunHistoryRead(run.id, page));
  // The revision changes with every change, so the demo's list is read again with it.
  const demo = isDemoMode ? demoRunHistory(demoProjectSectionTemplateRuns.find((entry) => entry.run.run_id === run.id)!) : null;
  const rows = demo ? demo.slice((page - 1) * RUN_HISTORY_PAGE, page * RUN_HISTORY_PAGE) : read.data?.rows;
  const total = demo?.length ?? read.data?.total ?? 0;
  if (!rows) return read.failed ? <EmptyState compact variant="error" title="Could not load the history" onRetry={read.reload} /> : <SkeletonRows label="Loading the history" rows={4} />;
  if (!rows.length && page === 1) return <EmptyState compact icon={<History />} title="No changes yet" description="Dates moved, steps skipped and people swapped show here." />;
  const shown = (page - 1) * RUN_HISTORY_PAGE + rows.length;
  return (
    <>
      <ul className={`divide-y divide-white/[0.06] ${page > 1 ? 'border-t border-white/[0.06]' : ''}`}>{rows.map((entry) => <Entry key={entry.id} entry={entry} run={run} onExplained={(delay) => {
        // The list has it at once; it is read again behind this.
        if (!isDemoMode) setReadData(templateRunHistoryRead(run.id, page), (now) => ({ total: now?.total ?? total, rows: (now?.rows ?? rows).map((row) => (row.id === entry.id ? { ...row, delay, explained: true } : row)) }));
      }} />)}</ul>
      {more && shown < total ? <Page run={run} page={page + 1} /> : <ShowMore shown={shown} total={total} step={RUN_HISTORY_PAGE} noun="changes" onMore={() => setMore(true)} />}
    </>
  );
}

function Entry({ entry, run, onExplained }: { entry: TemplateRunHistoryEntry; run: TemplateRunView; onExplained: (delay: TaskDelay | null) => void }) {
  const { undoTemplateRunChange, explainTemplateRunChange } = useApp();
  const [busy, setBusy] = useState(false);
  const [saying, setSaying] = useState(false);
  const undo = async () => {
    setBusy(true);
    try {
      await undoTemplateRunChange(run.id, entry.id);
      toast('success', 'Put back as it was');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not undo that');
    } finally {
      setBusy(false);
    }
  };
  // Someone without View delays is told that a reason is there, never what it is.
  const unseen = entry.explained && !entry.delay;
  const say = entry.delay ? 'Change the reason' : unseen ? 'Replace the reason' : 'Add a reason';
  return (
    <li className="flex items-start gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        <p className={`break-words text-sm ${entry.undone ? 'text-zinc-400 line-through' : 'text-zinc-100'}`}>{entry.summary}</p>
        {entry.note && <p className="mt-0.5 break-words text-sm text-zinc-300">{entry.note}</p>}
        {!entry.undone && entry.finish_from !== entry.finish_to && <p className="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-xs text-zinc-400">Finish <DateChange from={entry.finish_from} to={entry.finish_to} /></p>}
        {!entry.undone && entry.late && entry.late.days > 0 && (
          <p className="mt-1 break-words text-xs text-zinc-400">{entry.late.title ?? 'Everything'}, <span className="font-medium text-amber-300">{count(entry.late.days, 'working day')} later</span></p>
        )}
        {entry.delay && <div className="mt-2 rounded-lg bg-white/[0.04] px-3 py-2"><DelayNote delay={entry.delay} /></div>}
        {entry.can_explain && (
          <button type="button" onClick={() => setSaying(true)} aria-label={`${say} for: ${entry.summary}`}
            className="mt-1.5 rounded text-xs font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{say}</button>
        )}
        <p className="mt-1 text-xs text-zinc-400">
          {entry.actor_name ?? 'Someone'} · {formatDateTime(entry.created_at)}
          {entry.undone && ` · Undone${entry.undone.by_name ? ` by ${entry.undone.by_name}` : ''}`}
        </p>
      </div>
      {entry.can_undo && <Button variant="secondary" disabled={busy} onClick={() => void undo()}>{busy ? 'Undoing' : 'Undo'}</Button>}
      {saying && (
        <DelayDialog title={entry.delay ? 'Change the reason' : unseen ? 'Replace the reason' : 'Why was it later?'} delay={entry.delay} unseen={unseen} run={run} onClose={() => setSaying(false)}
          onSave={(delay) => explainTemplateRunChange(run.id, entry.id, delay).then((delay) => { onExplained(delay); toast('success', 'Reason saved'); return null; }, sayWhy)} />
      )}
    </li>
  );
}
