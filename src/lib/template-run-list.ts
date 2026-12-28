import type { TemplateRunStepView, TemplateRunView } from './template-run-view';

/**
 * Work started from templates, as one line each: where it stands, what is
 * next and when it finishes. Made from the same view as the plan on its
 * section's page, so the list and the page never disagree. Pure and
 * client-safe; the server and the demo both list with it.
 */

/** What one run's line says. finished: no step is open, or its section or project is finished. */
export type TemplateRunStatus = 'on_time' | 'late' | 'needs_date' | 'paused' | 'finished';
/** What a list can be asked for. in_progress: everything not finished. */
export const RUN_FILTERS = ['in_progress', 'on_time', 'late', 'needs_date', 'paused', 'finished'] as const;
export type TemplateRunFilter = (typeof RUN_FILTERS)[number];

export interface TemplateRunRow {
  id: string;
  name: string;
  template: { id: string; name: string; version: number };
  project_id: string;
  project_name: string | null;
  section: { id: string; name: string; status: string } | null;
  owner: TemplateRunView['owner'];
  /** Who started it, and how. */
  run_by: { id: string; name: string | null } | null;
  via: 'app' | 'api' | 'mcp' | 'schedule';
  created_at: string;
  status: TemplateRunStatus;
  /** days_late: working days later than first planned; negative is earlier. open: a step has no date yet. */
  finish: { original: string | null; date: string | null; days_late: number | null; open: boolean };
  /** The step to look at: the longest overdue one, else one called late without a new date, else what can be worked on first. Null: none, or none the reader may see. */
  next: { task_id: string; title: string; due_date: string | null; overdue: boolean; delayed: boolean; ready: boolean; assignee_ids: string[] } | null;
  steps: { done: number; total: number };
  /** Whether the reader may change its key dates and lead times. */
  can_change_dates: boolean;
  /** Whether the reader may change who does what. */
  can_change_people: boolean;
}

export type TemplateRunCounts = Record<TemplateRunFilter, number>;

/** The steps someone could work on now, soonest first; else the next one waiting. A step split into subtasks is worked on through those. */
export function upNext(run: Pick<TemplateRunView, 'steps'>): TemplateRunStepView[] {
  const open = run.steps.filter((step) => step.status === 'open');
  const parents = new Map(run.steps.map((step) => [step.key, step]));
  const work = leavesOf(run).sort(soonest);
  // A subtask waits while its parent does.
  const ready = work.filter((step) => step.ready && (!step.parent || parents.get(step.parent)?.ready !== false));
  return ready.length ? ready : open.length ? work.slice(0, 1) : [];
}
const soonest = (a: TemplateRunStepView, b: TemplateRunStepView) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999');
/** The open steps people do: not the ones done through their subtasks. */
function leavesOf(run: Pick<TemplateRunView, 'steps'>): TemplateRunStepView[] {
  const open = run.steps.filter((step) => step.status === 'open');
  const split = new Set(open.map((step) => step.parent));
  return open.filter((step) => !split.has(step.key));
}

/** What a line needs beside the view. */
export interface RunRowFacts {
  run_by_name: string | null;
  via: TemplateRunRow['via'];
  /** Nothing left to do, or its section or project is finished. */
  finished: boolean;
  /** Its section is paused. */
  paused: boolean;
  /** The due dates of every open step, for a reader who sees only part of them too. */
  open_due: readonly (string | null)[];
  /** One of them was called late and has no new date yet. */
  delayed: boolean;
  /** Done and counted steps, for the same reason. */
  done: number;
  total: number;
  today: string;
}

export function runRow(run: TemplateRunView, facts: RunRowFacts): TemplateRunRow {
  // What people do comes first; a step split into subtasks is named only when it is the one late itself.
  const steps = [...leavesOf(run).sort(soonest), ...run.steps.filter((step) => step.status === 'open').sort(soonest)];
  const overdue = steps.find((step) => step.due_date && step.due_date < facts.today);
  const step = overdue ?? steps.find((entry) => entry.delayed) ?? upNext(run)[0];
  const status: TemplateRunStatus = facts.finished || !facts.open_due.length ? 'finished'
    : facts.paused ? 'paused'
      : facts.delayed || facts.open_due.some((due) => due && due < facts.today) ? 'needs_date'
        : (run.finish.days_late ?? 0) > 0 ? 'late' : 'on_time';
  return {
    id: run.id, name: run.name, template: run.template, project_id: run.project_id, project_name: run.project_name,
    section: run.section && { id: run.section.id, name: run.section.name, status: run.section.status }, owner: run.owner,
    run_by: run.run_by ? { id: run.run_by, name: facts.run_by_name } : null, via: facts.via, created_at: run.created_at, status,
    finish: { original: run.finish.original, date: run.finish.date, days_late: run.finish.days_late, open: run.finish.open },
    next: step?.task_id ? { task_id: step.task_id, title: step.title ?? '', due_date: step.due_date, overdue: !!overdue, delayed: step.delayed, ready: step.ready, assignee_ids: step.assignee_ids } : null,
    steps: { done: facts.done, total: facts.total }, can_change_dates: run.can.dates && status !== 'finished',
    can_change_people: run.can.change && run.roles.length > 0 && status !== 'finished',
  };
}

export const runMatches = (row: Pick<TemplateRunRow, 'status'>, filter: TemplateRunFilter) => (filter === 'in_progress' ? row.status !== 'finished' : row.status === filter);

/** What needs someone first: the latest, then what lacks a date, then by when it finishes. Paused work last. */
export const byNeed = (a: TemplateRunRow, b: TemplateRunRow): number =>
  Number(a.status === 'paused') - Number(b.status === 'paused')
  || Number(b.status === 'needs_date') - Number(a.status === 'needs_date')
  || Math.max(0, b.finish.days_late ?? 0) - Math.max(0, a.finish.days_late ?? 0)
  || (a.finish.date ?? '9999').localeCompare(b.finish.date ?? '9999') || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

export function countRuns(rows: readonly Pick<TemplateRunRow, 'status'>[], finished: number): TemplateRunCounts {
  const of = (status: TemplateRunStatus) => rows.filter((row) => row.status === status).length;
  return { in_progress: rows.filter((row) => row.status !== 'finished').length, on_time: of('on_time'), late: of('late'), needs_date: of('needs_date'), paused: of('paused'), finished };
}
