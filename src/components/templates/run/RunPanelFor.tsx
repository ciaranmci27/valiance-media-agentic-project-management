'use client';

import { EmptyState } from '@/components/ui/EmptyState';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { RunDatesPanel } from './RunDatesPanel';
import { RunHistoryPanel } from './RunHistoryPanel';
import { RunPeoplePanel } from './RunPeoplePanel';
import { useTemplateRun } from './useTemplateRun';

export type RunPanel = 'dates' | 'people' | 'history';
const TITLE: Record<RunPanel, string> = { dates: 'Change dates', people: 'Who does what', history: 'History' };

/** A panel about started work, opened from a list that only knows which work it is. */
export function RunPanelFor({ runId, name, panel, onClose }: { runId: string; name: string; panel: RunPanel; onClose: () => void }) {
  const { data, failed, reload } = useTemplateRun(runId);
  const run = data?.run;
  if (data && run) {
    if (panel === 'history') return <RunHistoryPanel run={run} onClose={onClose} />;
    if (panel === 'people' && run.can.change) return <RunPeoplePanel loaded={data} reload={reload} onClose={onClose} />;
    if (panel === 'dates' && (run.can.dates || (run.can.accept && run.dates_to_update.length > 0))) return <RunDatesPanel loaded={data} reload={reload} onClose={onClose} />;
  }
  const id = `run-${panel}-title`;
  return (
    <TaskPanelShell kind={panel === 'history' ? 'record' : 'form'} labelledBy={id} onClose={onClose} header={<PanelHeader id={id} title={TITLE[panel]} detail={name} onClose={onClose} />}>
      {run ? <EmptyState compact title={panel === 'dates' ? "You can't change these dates" : "You can't change who does what"} description={`${panel === 'dates' ? 'They move' : 'It changes'} steps that are not yours.${run.owner?.name ? ` Ask ${run.owner.name}.` : ''}`} />
        : failed ? <EmptyState compact variant="error" title="Could not load this" onRetry={reload} /> : <SkeletonRows label={`Loading ${TITLE[panel].toLowerCase()}`} rows={4} />}
    </TaskPanelShell>
  );
}
