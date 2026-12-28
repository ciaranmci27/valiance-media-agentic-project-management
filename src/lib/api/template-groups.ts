import type { SupabaseClient } from '@supabase/supabase-js';
import type { TemplateGroup } from '@/lib/template-groups';
import { callerHolds, type AgentCaller } from './agent-owners';
import { ApiError, forbidden, notFound } from './errors';
import { getTemplate, groupedTemplates, missingTemplatesSchema, requireRead, templatesMigrationPending } from './task-templates';
import { runReach } from './template-runs';
import type { TaskTemplateView } from '@/lib/task-templates';

/**
 * Groups of templates, for the API (v1, MCP) and the session routes.
 *
 * Who may do what:
 * - Reading: whoever may use templates. A group with no template the reader
 *   can open is not listed, unless they manage templates.
 * - Making, renaming and deleting one, and putting a template in it or taking
 *   it out: templates.manage. It changes where a template is listed, never
 *   what it makes, so it is no new version.
 *
 * A deleted group's templates stay and are listed on their own; restoring it
 * brings them back, except those put in another group since.
 */

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GROUP = 'id, name, created_at, updated_at';

function fail(error: { code?: string }): never {
  if (missingTemplatesSchema(error)) throw templatesMigrationPending();
  throw error;
}
function assertManages(caller: AgentCaller) {
  if (!callerHolds(caller, 'templates.manage')) throw forbidden('Changing template groups needs Manage templates', { reason: 'missing_permission', needs: 'templates.manage' });
}
const nameTaken = (name: string) => new ApiError(409, 'CONFLICT', `There is already a group called "${name}".`, { reason: 'name_taken', field: 'name' });

export async function listTemplateGroups(service: SupabaseClient, caller: AgentCaller): Promise<TemplateGroup[]> {
  requireRead(caller);
  const { data, error } = await service.from('template_groups').select(GROUP).is('deleted_at', null).order('name').order('id').limit(1000);
  // Before the database update there are none.
  if (error) { if (missingTemplatesSchema(error)) return []; throw error; }
  const groups = (data ?? []) as Row[];
  if (!groups.length) return [];
  const [templates, inUse] = await Promise.all([groupedTemplates(service, caller), inUseByGroup(service, caller)]);
  const counts = new Map<string, number>();
  for (const { group_id } of templates) counts.set(group_id, (counts.get(group_id) ?? 0) + 1);
  const manages = callerHolds(caller, 'templates.manage');
  return groups.filter((group) => manages || counts.has(group.id as string)).map((group) => ({ ...group, template_count: counts.get(group.id as string) ?? 0, in_use: inUse.get(group.id as string) ?? 0 }) as TemplateGroup);
}

async function inUseByGroup(service: SupabaseClient, caller: AgentCaller): Promise<Map<string, number>> {
  const reach = runReach(caller);
  if (!reach) return new Map();
  const { data, error } = await service.rpc('count_group_runs', { p_projects: reach.projects, p_member: reach.member });
  if (error) fail(error);
  return new Map(Object.entries(data as Record<string, number>));
}

/** One the caller may see. Out of reach, in Trash and missing read the same. */
export async function getTemplateGroup(service: SupabaseClient, caller: AgentCaller, id: string): Promise<TemplateGroup> {
  const group = (await listTemplateGroups(service, caller)).find((entry) => entry.id === id.toLowerCase());
  if (!group) throw notFound('Group');
  return group;
}

export async function createTemplateGroup(service: SupabaseClient, caller: AgentCaller, name: string): Promise<TemplateGroup> {
  assertManages(caller);
  const { data, error } = await service.from('template_groups').insert({ name, created_by: caller.memberId }).select(GROUP).single();
  if (error) { if (error.code === '23505') throw nameTaken(name); fail(error); }
  return { ...data as Row, template_count: 0, in_use: 0 } as unknown as TemplateGroup;
}

export async function renameTemplateGroup(service: SupabaseClient, caller: AgentCaller, id: string, name: string): Promise<{ before: TemplateGroup; group: TemplateGroup }> {
  assertManages(caller);
  const before = await getTemplateGroup(service, caller, id);
  await change(service, before.id, { name }, name, false);
  return { before, group: { ...before, name } };
}

export async function deleteTemplateGroup(service: SupabaseClient, caller: AgentCaller, id: string): Promise<TemplateGroup> {
  assertManages(caller);
  const group = await getTemplateGroup(service, caller, id);
  await change(service, group.id, { deleted_at: new Date().toISOString(), deleted_by: caller.memberId }, group.name, false);
  return group;
}

/** Undoes a delete. Its name taken since: rename the other one first. */
export async function restoreTemplateGroup(service: SupabaseClient, caller: AgentCaller, id: string): Promise<TemplateGroup> {
  assertManages(caller);
  if (!UUID.test(id)) throw notFound('Group');
  const { data, error } = await service.from('template_groups').select('id, name, deleted_at').eq('id', id).maybeSingle(); // includes-deleted: the one to restore
  if (error) fail(error);
  if (!data) throw notFound('Group');
  if (data.deleted_at) await change(service, id, { deleted_at: null, deleted_by: null }, data.name as string, true);
  return getTemplateGroup(service, caller, id);
}

async function change(service: SupabaseClient, id: string, patch: Row, name: string, inTrash: boolean) {
  const query = service.from('template_groups').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
  const { data, error } = await (inTrash ? query.not('deleted_at', 'is', null) : query.is('deleted_at', null)).select('id').maybeSingle();
  if (error) { if (error.code === '23505') throw nameTaken(name); fail(error); }
  if (!data && !inTrash) throw notFound('Group');
}

/** Puts a template in a group, or takes it out (null). Not a new version of it. */
export async function setTemplateGroup(service: SupabaseClient, caller: AgentCaller, templateId: string, groupId: string | null): Promise<{ before: TaskTemplateView; template: TaskTemplateView }> {
  assertManages(caller);
  const before = await getTemplate(service, caller, templateId);
  const group = groupId ? await getTemplateGroup(service, caller, groupId) : null;
  if ((before.group?.id ?? null) === (group?.id ?? null)) return { before, template: before };
  const { data, error } = await service.from('task_templates').update({ group_id: group?.id ?? null, updated_by: caller.memberId }).eq('id', before.id).is('deleted_at', null).select('updated_at').maybeSingle();
  if (error) fail(error);
  if (!data) throw notFound('Template');
  return { before, template: { ...before, group: group && { id: group.id, name: group.name }, updated_at: data.updated_at as string } };
}
