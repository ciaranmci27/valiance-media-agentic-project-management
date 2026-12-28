import { DEMO_TEMPLATE_PRINT, DEMO_TEMPLATE_WEBSITE, demoProjectSectionTemplateRuns, demoProjectSections, demoTaskTemplates } from './demo-data';
import { WorkspaceApiError } from './agent-workspace';
import type { TemplateGroup } from './template-groups';

/** Template groups in the demo: the server's part (lib/api/template-groups.ts) over a list of its own. */

const at = new Date().toISOString();
let groups: Pick<TemplateGroup, 'id' | 'name' | 'created_at' | 'updated_at'>[] = [{ id: '97097097-0001-4000-8000-000000000001', name: 'Client work', created_at: at, updated_at: at }];
/** Deleted ones, with the templates each held, for Undo. */
const trash = new Map<string, { group: (typeof groups)[number]; templates: string[] }>();
let made = 1;

const put = (templateId: string, group: { id: string; name: string } | null) => {
  const template = demoTaskTemplates.find((entry) => entry.id === templateId);
  if (template) template.group = group && { id: group.id, name: group.name };
};
for (const id of [DEMO_TEMPLATE_WEBSITE, DEMO_TEMPLATE_PRINT]) put(id, groups[0]);

const inIt = (id: string) => demoTaskTemplates.filter((template) => template.group?.id === id);
const inUse = (id: string) => demoProjectSectionTemplateRuns.filter((entry) => inIt(id).some((template) => template.id === entry.run.template_id)
  && demoProjectSections.find((section) => section.id === entry.initiative_id)?.status !== 'done').length;
const free = (name: string, but?: string) => {
  if (groups.some((group) => group.id !== but && group.name.toLowerCase() === name.toLowerCase())) throw new WorkspaceApiError(`There is already a group called "${name}".`, 409, 'CONFLICT', { reason: 'name_taken', field: 'name' });
};

export const demoTemplateGroups = (): TemplateGroup[] => [...groups].sort((a, b) => a.name.localeCompare(b.name)).map((group) => ({ ...group, template_count: inIt(group.id).length, in_use: inUse(group.id) }));

export function demoCreateGroup(name: string): TemplateGroup {
  free(name);
  const now = new Date().toISOString();
  const group = { id: `97097097-0001-4000-8000-${String(++made).padStart(12, '0')}`, name, created_at: now, updated_at: now };
  groups = [...groups, group];
  return { ...group, template_count: 0, in_use: 0 };
}
export function demoRenameGroup(id: string, name: string) {
  free(name, id);
  groups = groups.map((group) => (group.id === id ? { ...group, name } : group));
  for (const template of inIt(id)) put(template.id, { id, name });
}
export function demoDeleteGroup(id: string) {
  const group = groups.find((entry) => entry.id === id);
  if (!group) return;
  const templates = inIt(id).map((template) => template.id);
  trash.set(id, { group, templates });
  groups = groups.filter((entry) => entry.id !== id);
  for (const template of templates) put(template, null);
}
export function demoRestoreGroup(id: string) {
  const was = trash.get(id);
  if (!was) return;
  free(was.group.name);
  trash.delete(id);
  groups = [...groups, was.group];
  // One put in another group since stays there.
  for (const template of was.templates) if (!demoTaskTemplates.find((entry) => entry.id === template)?.group) put(template, was.group);
}
export const demoSetGroup = (templateId: string, groupId: string | null) => put(templateId, groups.find((group) => group.id === groupId) ?? null);
