import { z } from 'zod';
import { initialAssigneeFilter, type BoardScope } from './board-default';

const presentation = z.object({
  landing: z.enum(['overview', 'tasks']),
  layout: z.enum(['board', 'list', 'calendar', 'timeline']),
  group: z.enum(['section', 'status']),
  scope: z.enum(['mine', 'everyone']),
  foldDone: z.boolean(),
  priority: z.boolean(),
  updated: z.boolean(),
  showTags: z.boolean(),
  showSection: z.boolean(),
  assignMe: z.boolean(),
}).strict();

export const workspaceDefaultsSchema = presentation.extend({ pins: z.boolean() }).strict();
export type WorkspaceDefaults = z.infer<typeof workspaceDefaultsSchema>;
export const compatibility: WorkspaceDefaults = {
  landing: 'overview', layout: 'board', group: 'status', scope: 'mine', foldDone: true,
  priority: true, updated: true, showTags: true, showSection: true, assignMe: false, pins: true,
};
const common = { ...compatibility, landing: 'tasks', scope: 'everyone' } as const;
export const presets = {
  board: common,
  list: { ...common, layout: 'list', group: 'section' },
  calendar: { ...common, layout: 'calendar' },
  timeline: { ...common, layout: 'timeline' },
} satisfies Record<string, WorkspaceDefaults>;

const ids = z.array(z.string().min(1).max(100)).max(100);
// Only deliberate filters are saved. Search text stays in the current visit.
export const savedViewSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(60),
  start: presentation.pick({ layout: true, scope: true, group: true }),
  filters: z.object({
    status: z.array(z.enum(['todo', 'in_progress', 'in_review', 'done', 'backlog'])).max(5),
    priority: z.array(z.enum(['low', 'medium', 'high', 'urgent'])).max(4),
    assigneeIds: ids, initiativeIds: ids.optional(), tags: ids, unread: z.boolean().optional(),
  }).strict(),
}).strict();
export type SavedView = z.infer<typeof savedViewSchema>;
export const viewSettingsSchema = z.object({
  start: presentation.partial().optional(),
  views: z.array(savedViewSchema).max(30).refine(items => new Set(items.map(i => i.id)).size === items.length).optional(),
}).strict();
export type ViewSettings = z.infer<typeof viewSettingsSchema>;
const revision = z.number().int().min(0).max(2147483646);
export const experienceWriteSchema = z.union([
  z.object({ scope: z.literal('workspace'), revision, defaults: workspaceDefaultsSchema, apply: z.enum(['all', 'new']) }).strict(),
  z.object({ scope: z.enum(['project', 'personal']), projectId: z.string().uuid(), revision, settings: viewSettingsSchema }).strict(),
]);
export type ExperienceWrite = z.infer<typeof experienceWriteSchema>;
export interface WorkspaceExperience {
  revision: number;
  history: { revision: number; from: string | null; defaults: WorkspaceDefaults }[];
}
export interface ViewDocument { revision: number; settings: ViewSettings }
export interface ExperienceData {
  ready: boolean;
  workspace: WorkspaceExperience;
  project: ViewDocument;
  personal: ViewDocument;
  overrides?: string[];
}
export function emptyExperience(): ExperienceData {
  return {
    ready: true, workspace: { revision: 0, history: [] },
    project: { revision: 0, settings: {} }, personal: { revision: 0, settings: {} },
  };
}

/** "New projects only" keeps the prior policy for projects created before publication. */
export function workspaceFor(workspace: WorkspaceExperience, created: string) {
  return workspace.history.findLast(entry => entry.from === null || Date.parse(created) >= Date.parse(entry.from));
}

export function resolveExperience(data: ExperienceData, created: string): WorkspaceDefaults {
  const defaults = workspaceFor(data.workspace, created)?.defaults ?? compatibility;
  return { ...defaults, ...data.project.settings.start, ...(defaults.pins && data.personal.settings.start) };
}

export function publishExperience(data: ExperienceData, write: ExperienceWrite, now: string): ExperienceData {
  if (data[write.scope].revision !== write.revision) throw new Error('These settings changed. Reload before saving again.');
  const revision = write.revision + 1;
  if (write.scope !== 'workspace') return { ...data, [write.scope]: { revision, settings: write.settings } };
  const entry = { revision, from: write.apply === 'new' ? now : null, defaults: write.defaults };
  return { ...data, workspace: { revision, history: [...data.workspace.history, entry] } };
}

/** Page and home sidebar must agree, including Back to an explicit Overview. */
export function projectDestination(query: Pick<URLSearchParams, 'get'>, landing: WorkspaceDefaults['landing']) {
  return query.get('tab') || (['saved', 'layout', 'assignee'].some(key => query.get(key)) ? 'tasks' : landing);
}

export function openingAssignees(memberId: string | null, url: string | null, scope: BoardScope | null, selected: string[]) {
  if (!url?.trim() && selected.length) return selected;
  return initialAssigneeFilter({ memberId, url, stored: scope, lastChoice: null });
}
