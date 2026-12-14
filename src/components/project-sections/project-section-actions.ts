import { clientUuid } from '@/lib/client-uuid';
import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables } from '@/lib/query-cache';
import { PROJECT_SECTION_TABLES } from '@/lib/reads';
import { demoProjectSectionEntries, demoProjectSections } from '@/lib/demo-data';
import type { ProjectSection, ProjectSectionEntry } from '@/lib/types';
import type {
  CreateProjectSectionEntryInput, CreateProjectSectionInput, ProjectSectionEntryView, ProjectSectionView, UpdateProjectSectionEntryInput, UpdateProjectSectionInput,
} from '@/lib/project-sections';

/**
 * The section writes the screens make, through the session routes. Each
 * marks the section reads stale so every screen showing one refreshes.
 * In demo mode the demo rows change in place instead (nothing leaves the
 * browser; a reload starts the demo over).
 */

const base = (projectId: string) => `/api/workspace/projects/${encodeURIComponent(projectId)}/initiatives`;
const one = (projectId: string, sectionId: string) => `${base(projectId)}/${encodeURIComponent(sectionId)}`;

const refresh = () => invalidateTables([...PROJECT_SECTION_TABLES, 'project_context']);

/** Demo rows in Trash: they leave the demo arrays and come back on restore. */
const demoTrash = new Map<string, ProjectSection>();
const demoEntryTrash = new Map<string, ProjectSectionEntry>();

/** Undo for a demo log entry just moved to Trash; false when it is not there. */
export function restoreDemoProjectSectionEntry(entryId: string): boolean {
  const row = demoEntryTrash.get(entryId);
  if (!row) return false;
  demoEntryTrash.delete(entryId);
  demoProjectSectionEntries.push(row);
  refresh();
  return true;
}

export async function createProjectSection(projectId: string, input: CreateProjectSectionInput, demo: { isDemo: boolean; memberId: string | null }): Promise<{ id: string }> {
  if (demo.isDemo) {
    const now = new Date().toISOString();
    const row: ProjectSection = {
      id: clientUuid(),
      project_id: projectId,
      name: input.name.trim(),
      description: input.description ?? '',
      owner_member_id: input.owner_member_id ?? null,
      owner_group_id: input.owner_group_id ?? null,
      status: input.status ?? 'planned',
      health: input.status === 'active' ? input.health ?? null : null,
      start_date: input.start_date ?? null,
      target_date: input.target_date ?? null,
      sort_order: input.sort_order ?? demoProjectSections.filter((i) => i.project_id === projectId).length,
      created_by: demo.memberId,
      created_at: now,
      updated_at: now,
    };
    demoProjectSections.push(row);
    refresh();
    return { id: row.id };
  }
  const created = await workspaceApi<ProjectSectionView>(base(projectId), { method: 'POST', body: input });
  refresh();
  return { id: created.id };
}

export async function updateProjectSection(projectId: string, sectionId: string, input: UpdateProjectSectionInput, isDemo: boolean): Promise<void> {
  if (isDemo) {
    const row = demoProjectSections.find((i) => i.id === sectionId);
    if (row) {
      Object.assign(row, Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)), { updated_at: new Date().toISOString() });
      if (row.status !== 'active') row.health = null;
    }
    refresh();
    return;
  }
  await workspaceApi(one(projectId, sectionId), { method: 'PATCH', body: input });
  refresh();
}

export async function trashProjectSection(projectId: string, sectionId: string, isDemo: boolean): Promise<void> {
  if (isDemo) {
    const index = demoProjectSections.findIndex((i) => i.id === sectionId);
    if (index >= 0) demoTrash.set(sectionId, demoProjectSections.splice(index, 1)[0]);
    refresh();
    return;
  }
  await workspaceApi(one(projectId, sectionId), { method: 'DELETE' });
  refresh();
}

export async function restoreProjectSection(projectId: string, sectionId: string, isDemo: boolean): Promise<void> {
  if (isDemo) {
    const row = demoTrash.get(sectionId);
    if (row) {
      demoTrash.delete(sectionId);
      demoProjectSections.push(row);
    }
    refresh();
    return;
  }
  await workspaceApi(`${one(projectId, sectionId)}/restore`, { method: 'POST' });
  refresh();
}

export async function addProjectSectionEntry(
  projectId: string, sectionId: string, input: CreateProjectSectionEntryInput, demo: { isDemo: boolean; memberId: string | null },
): Promise<void> {
  if (demo.isDemo) {
    const now = new Date().toISOString();
    const row: ProjectSectionEntry = {
      id: clientUuid(),
      initiative_id: sectionId,
      project_id: projectId,
      kind: input.kind,
      title: input.title.trim(),
      body: input.body ?? '',
      task_id: input.task_id ?? null,
      status: input.kind === 'issue' ? 'open' : null,
      resolved_at: null,
      resolved_by: null,
      created_by: demo.memberId,
      created_at: now,
      updated_at: now,
    };
    demoProjectSectionEntries.push(row);
    refresh();
    return;
  }
  await workspaceApi<ProjectSectionEntryView>(`${one(projectId, sectionId)}/entries`, { method: 'POST', body: input });
  refresh();
}

export async function updateProjectSectionEntry(
  projectId: string, sectionId: string, entryId: string, input: UpdateProjectSectionEntryInput, demo: { isDemo: boolean; memberId: string | null },
): Promise<void> {
  if (demo.isDemo) {
    const row = demoProjectSectionEntries.find((e) => e.id === entryId);
    if (row) {
      const now = new Date().toISOString();
      if (input.title !== undefined) row.title = input.title.trim();
      if (input.body !== undefined) row.body = input.body;
      if (input.task_id !== undefined) row.task_id = input.task_id;
      if (input.status !== undefined && row.kind === 'issue') {
        row.status = input.status;
        row.resolved_at = input.status === 'resolved' ? now : null;
        row.resolved_by = input.status === 'resolved' ? demo.memberId : null;
      }
      row.updated_at = now;
    }
    refresh();
    return;
  }
  await workspaceApi(`${one(projectId, sectionId)}/entries/${encodeURIComponent(entryId)}`, { method: 'PATCH', body: input });
  refresh();
}

export async function trashProjectSectionEntry(projectId: string, sectionId: string, entryId: string, isDemo: boolean): Promise<void> {
  if (isDemo) {
    const index = demoProjectSectionEntries.findIndex((e) => e.id === entryId);
    if (index >= 0) demoEntryTrash.set(entryId, demoProjectSectionEntries.splice(index, 1)[0]);
    refresh();
    return;
  }
  await workspaceApi(`${one(projectId, sectionId)}/entries/${encodeURIComponent(entryId)}`, { method: 'DELETE' });
  refresh();
}

/**
 * The section just moved to Trash from its own page, for the Sections
 * tab it lands on to offer Undo in place. The tab reads it on mount (a pure
 * read, safe to run twice) and clears it once shown.
 */
let trashNotice: { projectId: string; id: string; name: string } | null = null;

export function leaveTrashNotice(notice: { projectId: string; id: string; name: string }) {
  trashNotice = notice;
}

export function peekTrashNotice(projectId: string): { id: string; name: string } | null {
  return trashNotice && trashNotice.projectId === projectId ? { id: trashNotice.id, name: trashNotice.name } : null;
}

export function clearTrashNotice(id: string) {
  if (trashNotice?.id === id) trashNotice = null;
}

/** What a failed write says. */
export function writeError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
