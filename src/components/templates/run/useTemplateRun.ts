'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { WorkspaceApiError } from '@/lib/agent-workspace';
import { demoProjects, demoProjectSectionTemplateRuns, demoProjectSections } from '@/lib/demo-data';
import { demoTemplateAt } from '@/lib/template-demo';
import { useDemo } from '@/lib/demo-context';
import { useRead, type Read } from '@/lib/query-cache';
import { templateRunRead, useBillingToday, workspaceDaysRead } from '@/lib/reads';
import { useApp } from '@/lib/store';
import type { RunPlan, RunState } from '@/lib/template-run';
import { demoRunView, type DemoRunContext, type DemoRunEntry } from '@/lib/template-run-demo';
import { previewChange, type ChangeTemplateRunInput, type TemplateRunChangeResult, type TemplateRunView } from '@/lib/template-run-view';
import { projectDays } from '@/lib/working-days';

export interface LoadedRun { run: TemplateRunView; state: RunState | null }

/** A demo run with the rows of the store around it. */
export function demoContextOf(entry: DemoRunEntry, { tasks, projects, team, days, today }: Pick<ReturnType<typeof useApp>, 'tasks' | 'projects' | 'team'> & { days: Parameters<typeof projectDays>[1]; today: string }): DemoRunContext | null {
  const template = demoTemplateAt(entry.run.template_id, entry.template_version);
  if (!template) return null;
  const project = projects.find((candidate) => candidate.id === entry.project_id) ?? demoProjects.find((candidate) => candidate.id === entry.project_id);
  return {
    tasks, template, section: demoProjectSections.find((section) => section.id === entry.initiative_id) ?? null, projectName: project?.name ?? null,
    calendar: projectDays(project?.schedule_calendar, days), nameOf: (id) => team.find((member) => member.id === id)?.name ?? null, me: null, today,
  };
}

/** Changes whenever a demo run does: its rows are changed in place. */
export const demoVersionRead: Read<number> = { key: 'demo-template-runs', tables: ['task_template_runs', 'task_template_run_changes'], load: async () => Date.now() };

/** Work started from a template, for every screen that shows or changes it. null: not from a template. */
export function useTemplateRun(runId: string | null | undefined): { data: LoadedRun | null; failed: boolean; reload: () => void } {
  const { isDemoMode } = useDemo();
  const { tasks, projects, team } = useApp();
  const today = useBillingToday();
  const read = useRead(runId && !isDemoMode ? templateRunRead(runId) : null);
  const version = useRead(runId && isDemoMode ? demoVersionRead : null).data;
  const days = useRead(isDemoMode ? workspaceDaysRead(true) : null).data?.calendar ?? null;
  const demo = useMemo((): LoadedRun | null => {
    if (!isDemoMode || !runId) return null;
    const entry = demoProjectSectionTemplateRuns.find((candidate) => candidate.run.run_id === runId);
    const context = entry && demoContextOf(entry, { tasks, projects, team, days, today });
    return context ? demoRunView(entry, context) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version: a demo run changes in place
  }, [isDemoMode, runId, tasks, projects, team, days, today, version]);
  if (isDemoMode) return { data: demo, failed: false, reload: () => {} };
  return { data: read.data ?? null, failed: read.failed && !read.data, reload: read.reload };
}

export interface RunPreview {
  /** What it would do. Null while it is worked out, or when it cannot be. */
  result: TemplateRunChangeResult | null;
  /** Why it would be refused. */
  problem: RunPlan['problems'][number] | null;
  /** The answer did not come. */
  error: string | null;
  retry: () => void;
}

/** What the server refused, as the screens show it. */
export function problemOf(error: unknown): RunPlan['problems'][number] | null {
  if (!(error instanceof WorkspaceApiError)) return null;
  const details = error.details as { errors?: RunPlan['problems'] } | null | undefined;
  return details?.errors?.[0] ?? null;
}
export const reasonFor = (error: unknown): string | null => {
  const reason = error instanceof WorkspaceApiError ? (error.details as { reason?: unknown } | null | undefined)?.reason : null;
  return typeof reason === 'string' ? reason : null;
};

/** What a change refused for want of a reason would move later. */
export function refusedMoves(error: unknown): { moves: { task_id: string; title: string; from: string | null; to: string | null }[]; hidden: number } {
  const details = error instanceof WorkspaceApiError ? error.details as Partial<ReturnType<typeof refusedMoves>> | null | undefined : null;
  return { moves: details?.moves ?? [], hidden: details?.hidden ?? 0 };
}

/**
 * What a change would do. Worked out here at once for someone who sees every
 * step (the same code the server runs when it is sent), else asked for.
 */
export function useRunPreview(loaded: LoadedRun | null, input: ChangeTemplateRunInput | null): RunPreview {
  const { changeTemplateRun } = useApp();
  const today = useBillingToday();
  const key = input && loaded ? JSON.stringify([loaded.run.revision, input]) : null;
  // A task that is not a step yet joins on the server, which works that out.
  const joins = !!input?.date_rules?.some(({ step }) => !loaded?.state?.steps.some((entry) => entry.key === step || entry.task_id === step));
  const local = useMemo(() => {
    if (!key || !loaded?.state || !input || joins) return null;
    const { result, problem } = previewChange(loaded.run, loaded.state, input, today);
    return { result: problem ? null : result, problem };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key holds the run's revision and the whole input
  }, [key, loaded?.state, today, joins]);
  const [asked, setAsked] = useState<{ key: string; result: TemplateRunChangeResult | null; problem: RunPreview['problem']; error: string | null } | null>(null);
  const [again, setAgain] = useState(0);
  const remote = !!key && (!loaded?.state || joins);
  useEffect(() => {
    if (!remote || !key || !loaded || !input) return;
    let gone = false;
    const timer = window.setTimeout(async () => {
      try {
        const result = await changeTemplateRun(loaded.run.id, { ...input, dry_run: true });
        if (!gone) setAsked({ key, result, problem: null, error: null });
      } catch (error) {
        const problem = problemOf(error);
        if (!gone) setAsked({ key, result: null, problem, error: problem ? null : error instanceof Error ? error.message : 'Could not work out the dates' });
      }
    }, 200);
    return () => { gone = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key holds the run's revision and the whole input
  }, [remote, key, again]);
  const retry = useCallback(() => { setAsked(null); setAgain((n) => n + 1); }, []);
  if (local) return { ...local, error: null, retry };
  const answer = asked?.key === key ? asked : null;
  return { result: answer?.result ?? null, problem: answer?.problem ?? null, error: answer?.error ?? null, retry };
}
