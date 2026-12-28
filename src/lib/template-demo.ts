import { clientUuid } from '@/lib/client-uuid';
import { demoProjects, demoTaskTemplates } from './demo-data';
import { taskCount, type TaskTemplateView, type TemplateTask } from './task-templates';
import type { documentOf } from './template-editor';

/**
 * Templates changed in the demo: the server's part, in memory. What was
 * already started keeps the version it started with, as it does for real.
 */
const edited = new Map<string, TaskTemplateView[]>();
const original = (id: string) => demoTaskTemplates.find((template) => template.id === id);

/** A template as it is now. The group it is in is kept with the original. */
export function demoTemplateNow(id: string): TaskTemplateView | undefined {
  const base = original(id);
  const last = edited.get(id)?.at(-1);
  return base && last ? { ...last, group: base.group } : base;
}

/** The version a run started with. */
export const demoTemplateAt = (id: string, version?: number): TaskTemplateView | undefined => edited.get(id)?.find((template) => template.version === version) ?? original(id);

export const demoTemplates = (): TaskTemplateView[] => demoTaskTemplates.map((template) => demoTemplateNow(template.id)!);

const shape = (doc: ReturnType<typeof documentOf>) => ({
  ...doc, item_count: doc.items.length, task_count: taskCount(doc.items as TemplateTask[]),
  project_name: demoProjects.find((project) => project.id === doc.project_id)?.name ?? null, updated_at: new Date().toISOString(),
});

export function saveDemoTemplate(id: string, doc: ReturnType<typeof documentOf>): TaskTemplateView {
  const now = demoTemplateNow(id);
  if (!now) throw new Error('This template is not in the demo.');
  const next = { ...now, ...shape(doc), version: now.version + 1 };
  edited.set(id, [...(edited.get(id) ?? []), next]);
  return next;
}

export function createDemoTemplate(doc: ReturnType<typeof documentOf>): TaskTemplateView {
  const made: TaskTemplateView = {
    ...shape(doc), id: clientUuid(), version: 1, run_count: 0, last_run_at: null, created_by: null, created_by_name: null, created_at: new Date().toISOString(),
  };
  demoTaskTemplates.push(made);
  return made;
}
