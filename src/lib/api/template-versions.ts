import type { SupabaseClient } from '@supabase/supabase-js';
import {
  assignTemplateKeys, keyDatesOf, RUNNER, taskCount, templateScope,
  type TaskTemplateView, type TemplateField, type TemplateKeyDate, type TemplateRole, type TemplateTask, type TemplateVersionSummary, type TemplateVersionView,
} from '@/lib/task-templates';
import type { DayOff, TemplateInput } from '@/lib/template-dates';
import { accessAllowsProject } from './access';
import { callerChannel, type AgentCaller } from './agent-owners';
import { notFound } from './errors';
import { readPage } from './pagination';
import { activeMembers, loadTemplateRow, memberNames, updateTemplate, reachableProjects, readsAllProjects } from './task-templates';

/**
 * A template's earlier versions. The database keeps each one as it was
 * saved; whoever may read the template reads them, except a version saved
 * while it belonged to a project they cannot open, which reads as missing.
 * Restoring one saves its content as a new version, so nothing is ever lost
 * either way.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are validated by the database's own checks
type Row = Record<string, any>;
const reaches = (caller: AgentCaller, projectId: string) => accessAllowsProject(caller.access, projectId, callerChannel(caller));
const arrayOf = <T>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);

function summaryOf(row: Row, current: number, names: Map<string, string>): TemplateVersionSummary {
  const items = arrayOf<TemplateTask>(row.content?.items);
  return {
    version: row.version,
    current: row.version === current,
    name: row.content?.name ?? '',
    item_count: items.length,
    task_count: taskCount(items),
    saved_by: row.saved_by ?? null,
    saved_by_name: row.saved_by ? names.get(row.saved_by) ?? null : null,
    saved_at: row.saved_at,
  };
}

/** Every version kept, newest first, paged, without its tasks. */
export async function listTemplateVersions(service: SupabaseClient, caller: AgentCaller, templateId: string, page: { offset: number; limit: number }): Promise<{ rows: TemplateVersionSummary[]; total: number }> {
  const template = await loadTemplateRow(service, caller, templateId);
  let query = service.from('task_template_versions').select('version, content, saved_by, saved_at', { count: 'exact' }).eq('template_id', templateId);
  if (!readsAllProjects(caller)) {
    const open = reachableProjects(caller);
    query = query.or(`content->>project_id.is.null${open.length ? `,content->>project_id.in.(${open.join(',')})` : ''}`);
  }
  const { data, count, error } = await readPage(query.order('version', { ascending: false }), page);
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  const names = await memberNames(service, rows.map((row) => row.saved_by));
  return { rows: rows.map((row) => summaryOf(row, template.version, names)), total: count ?? rows.length };
}

/** One version with everything it held. */
export async function getTemplateVersion(service: SupabaseClient, caller: AgentCaller, templateId: string, version: number): Promise<TemplateVersionView> {
  const template = await loadTemplateRow(service, caller, templateId);
  if (!Number.isInteger(version) || version < 1 || version > 2_147_483_647) throw notFound('Version');
  const { data, error } = await service.from('task_template_versions').select('version, content, saved_by, saved_at')
    .eq('template_id', templateId).eq('version', version).maybeSingle();
  if (error) throw error;
  const projectId = ((data as Row | null)?.content?.project_id as string | null) ?? null;
  // Never kept, and saved in a project out of reach, read the same.
  if (!data || (projectId && !reaches(caller, projectId))) throw notFound('Version');
  const row = data as Row;
  const content = row.content as Row;
  return {
    ...summaryOf(row, template.version, await memberNames(service, [row.saved_by])),
    description: content.description ?? '',
    guidance: content.guidance ?? '',
    project_id: projectId,
    scope: templateScope(projectId),
    key_dates: keyDatesOf(arrayOf<TemplateKeyDate>(content.key_dates)),
    roles: arrayOf<TemplateRole>(content.roles),
    inputs: arrayOf<TemplateInput>(content.inputs),
    day_off: (content.day_off as DayOff | null | undefined) ?? null,
    fields: arrayOf<TemplateField>(content.fields),
    items: assignTemplateKeys(arrayOf<TemplateTask>(content.items)),
  };
}

/**
 * Saves an earlier version's content again, as the newest version. Where the
 * template is used stays as it is now, so a restore never stops a schedule.
 * People who have left since are taken off their steps, each named in notes.
 */
export async function restoreTemplateVersion(
  service: SupabaseClient, caller: AgentCaller, templateId: string, version: number, expectedVersion?: number,
): Promise<{ before: TaskTemplateView; template: TaskTemplateView; notes: string[] }> {
  const old = await getTemplateVersion(service, caller, templateId, version);
  const named = [
    ...old.items.flatMap((task) => [task.assignee, ...(task.subtasks ?? []).map((subtask) => subtask.assignee)]),
    ...old.roles.map((role) => role.default_member_id),
  ].filter((id): id is string => !!id && id !== RUNNER);
  const active = await activeMembers(service, named);
  const left = [...new Set(named.filter((id) => !active.has(id)))];
  const names = await memberNames(service, left);
  const keep = <T extends { assignee?: string | null }>(task: T): T => (task.assignee && left.includes(task.assignee) ? { ...task, assignee: null } : task);
  const { before, template } = await updateTemplate(service, caller, templateId, {
    name: old.name, description: old.description, guidance: old.guidance, key_dates: old.key_dates, fields: old.fields, inputs: old.inputs, day_off: old.day_off,
    roles: old.roles.map((role) => (role.default_member_id && left.includes(role.default_member_id) ? { ...role, default_member_id: null } : role)),
    items: old.items.map((task) => ({ ...keep(task), subtasks: (task.subtasks ?? []).map(keep) })),
    ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
  });
  return { before, template, notes: left.map((id) => `${names.get(id) ?? 'Someone'} is no longer active, so their steps have nobody.`) };
}
