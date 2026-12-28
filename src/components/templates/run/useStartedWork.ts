'use client';

import { useMemo } from 'react';
import { demoProjectSectionTemplateRuns, demoTaskTemplates } from '@/lib/demo-data';
import { useDemo } from '@/lib/demo-context';
import type { DelayReportAnswer, REPORT_STATUSES } from '@/lib/delay-report';
import { useRead } from '@/lib/query-cache';
import { delayReportRead, STARTED_WORK_PAGE, startedWorkRead, useBillingToday, workspaceDaysRead, type StartedWork, type StartedWorkScope } from '@/lib/reads';
import { useApp } from '@/lib/store';
import { demoDelayReport, demoRunRow } from '@/lib/template-run-demo';
import { byNeed, countRuns, runMatches, type TemplateRunFilter } from '@/lib/template-run-list';
import { demoContextOf, demoVersionRead } from './useTemplateRun';

interface Answer<T> { data: T | null; failed: boolean; reload: () => void }

/** The demo's runs in a scope, with the rows around each. Null outside the demo. */
function useDemoRuns(scope: StartedWorkScope | null) {
  const { isDemoMode } = useDemo();
  const { tasks, projects, team } = useApp();
  const today = useBillingToday();
  const version = useRead(isDemoMode ? demoVersionRead : null).data;
  const days = useRead(isDemoMode ? workspaceDaysRead(true) : null).data?.calendar ?? null;
  const key = scope && JSON.stringify(scope);
  return useMemo(() => {
    if (!isDemoMode || !scope) return null;
    return demoProjectSectionTemplateRuns
      .filter((entry) => ('template_id' in scope ? entry.run.template_id === scope.template_id : demoTaskTemplates.find((template) => template.id === entry.run.template_id)?.group?.id === scope.group_id))
      .flatMap((entry) => { const context = demoContextOf(entry, { tasks, projects, team, days, today }); return context ? [{ entry, context }] : []; });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key holds the scope; version: a demo run changes in place
  }, [isDemoMode, key, tasks, projects, team, days, today, version]);
}

/** A page of started work, what needs someone first. Null scope: nothing is read. */
export function useStartedWork(scope: StartedWorkScope | null, status: TemplateRunFilter, page = 1): Answer<StartedWork> {
  const { isDemoMode } = useDemo();
  const read = useRead(scope && !isDemoMode ? startedWorkRead(scope, status, page) : null);
  const runs = useDemoRuns(scope);
  const demo = useMemo((): StartedWork | null => {
    if (!runs) return null;
    const rows = runs.map(({ entry, context }) => demoRunRow(entry, context)).sort(byNeed);
    const matching = rows.filter((row) => runMatches(row, status));
    return { rows: matching.slice((page - 1) * STARTED_WORK_PAGE, page * STARTED_WORK_PAGE), total: matching.length, counts: countRuns(rows, rows.filter((row) => row.status === 'finished').length), complete: true };
  }, [runs, status, page]);
  return isDemoMode ? { data: demo, failed: false, reload: () => {} } : { data: read.data ?? null, failed: read.failed && !read.data, reload: read.reload };
}

export function useDelayReport(scope: StartedWorkScope, status: (typeof REPORT_STATUSES)[number]): Answer<DelayReportAnswer> {
  const { isDemoMode } = useDemo();
  const read = useRead(isDemoMode ? null : delayReportRead(scope, status));
  const runs = useDemoRuns(scope);
  const demo = useMemo(() => runs && demoDelayReport(runs.filter(({ entry, context }) => status === 'all' || (demoRunRow(entry, context).status === 'finished') === (status === 'finished'))), [runs, status]);
  return isDemoMode ? { data: demo, failed: false, reload: () => {} } : { data: read.data ?? null, failed: read.failed && !read.data, reload: read.reload };
}
