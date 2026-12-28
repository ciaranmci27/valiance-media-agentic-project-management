'use client';

import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables } from '@/lib/query-cache';
import { TEMPLATE_TABLES } from '@/lib/reads';
import { demoCreateGroup, demoDeleteGroup, demoRenameGroup, demoRestoreGroup, demoSetGroup } from '@/lib/template-groups-demo';
import type { TemplateGroup } from '@/lib/template-groups';
import { toast } from '@/components/ui/Toast';

/** Changes to template groups. Every list that shows them is read again. */

const url = (id: string) => `/api/workspace/template-groups/${encodeURIComponent(id)}`;
const changed = () => invalidateTables(['template_groups', ...TEMPLATE_TABLES]);
export const sayWhy = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

export async function createGroup(name: string, isDemo: boolean): Promise<TemplateGroup> {
  const group = isDemo ? demoCreateGroup(name) : await workspaceApi<TemplateGroup>('/api/workspace/template-groups', { method: 'POST', body: { name } });
  changed();
  return group;
}

export async function renameGroup(id: string, name: string, isDemo: boolean) {
  if (isDemo) demoRenameGroup(id, name); else await workspaceApi(url(id), { method: 'PATCH', body: { name } });
  changed();
}

/** Puts templates in a group, or takes them out (null). Says how many could not be. */
export async function putInGroup(templateIds: readonly string[], groupId: string | null, isDemo: boolean): Promise<{ failed: number; error: unknown }> {
  let failed = 0;
  let error: unknown = null;
  for (const id of templateIds) {
    try {
      if (isDemo) demoSetGroup(id, groupId); else await workspaceApi(`/api/workspace/task-templates/${encodeURIComponent(id)}/group`, { method: 'PUT', body: { group_id: groupId } });
    } catch (err) { failed++; error = err; }
  }
  changed();
  return { failed, error };
}

/** Deletes it at once, with Undo. Its templates stay. */
export async function deleteGroup(group: Pick<TemplateGroup, 'id' | 'name'>, isDemo: boolean): Promise<boolean> {
  const restore = async () => {
    try {
      if (isDemo) demoRestoreGroup(group.id); else await workspaceApi(`${url(group.id)}/restore`, { method: 'POST' });
      changed();
    } catch (error) { toast('error', sayWhy(error, 'Could not bring the group back')); }
  };
  try {
    if (isDemo) demoDeleteGroup(group.id); else await workspaceApi(url(group.id), { method: 'DELETE' });
    changed();
    toast('success', `Deleted ${group.name}. Its templates are still here.`, { action: { label: 'Undo', onClick: () => void restore() } });
    return true;
  } catch (error) {
    toast('error', sayWhy(error, 'Could not delete the group'));
    return false;
  }
}
