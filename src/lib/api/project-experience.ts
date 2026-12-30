import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { compatibility, emptyExperience, preferencesSchema, publishExperience, viewSettingsSchema, workspaceDefaultsSchema, workspaceFor,
  type ExperienceData, type ExperienceWrite, type ViewSettings } from '@/lib/project-experience';
import { PERMISSION_IMPLIED_BY } from '@/lib/access-control';
import { accessAllowsProject } from './access';
import { callerChannel, callerHolds, type AgentCaller } from './agent-owners';
import { ApiError, badRequest, conflict, forbidden, notFound } from './errors';
import { readProjectsMode } from './home-project';
import { assertOwnerCaller, assertPersonCaller } from './people-only';
import { readAll } from './read-all';

const reload = 'These settings changed. Reload before saving again.';
const history = z.array(z.object({
  revision: z.number().int().positive(), from: z.string().datetime().nullable(), defaults: workspaceDefaultsSchema,
}));
const keyFor = (project: string, member?: string) => member ? `personal:${project}:${member}` : `project:${project}`;
const preferencesKey = (member: string) => `member:${member}`;

function parseProjectId(id: string) {
  if (!z.string().uuid().safeParse(id).success) throw badRequest('Invalid projectId');
  return id.toLowerCase();
}

function permitted(caller: AgentCaller, id: string, mode: Awaited<ReturnType<typeof readProjectsMode>>) {
  if (!accessAllowsProject(caller.access, id, callerChannel(caller))) return false;
  if (!mode.ready) return true;
  if (mode.mode === 'home_only') return mode.home_project?.id === id;
  return mode.home_in_use || mode.home_project?.id !== id;
}

/** Never load other people's preferences. Resolve the workspace policy for a
 * single project before sending it to a member. Without a project, everyone
 * gets the current policy and their own preferences. History and project
 * exceptions are the Owner's. */
export async function readExperience(service: SupabaseClient, caller: AgentCaller, projectId?: string): Promise<ExperienceData> {
  const id = projectId === undefined ? undefined : parseProjectId(projectId);
  // Use the same scope alternatives as the route and intersect with the
  // member's project reach, including for the workspace exceptions list.
  const canRead = callerHolds(caller, 'projects.read')
    || PERMISSION_IMPLIED_BY['projects.read']?.some(permission => callerHolds(caller, permission));
  if (id && (!canRead || !accessAllowsProject(caller.access, id, callerChannel(caller)))) {
    throw forbidden('This project is not available');
  }
  const isOwner = caller.access.role === 'owner';
  const result = emptyExperience();
  const keys = id ? ['workspace', keyFor(id), keyFor(id, caller.memberId), preferencesKey(caller.memberId)]
    : ['workspace', preferencesKey(caller.memberId)];
  const [docs, project, mode] = await Promise.all([
    service.from('project_experience').select('document_key, revision, document').in('document_key', keys),
    id ? service.from('projects').select('created_at').eq('id', id).is('deleted_at', null).maybeSingle() : null,
    readProjectsMode(service),
  ]);
  if (project?.error) throw project.error;
  if (id && (!project?.data || !permitted(caller, id, mode))) throw notFound('Project');
  if (docs.error) {
    if (['42P01', 'PGRST205'].includes(docs.error.code)) return { ...result, ready: false };
    throw docs.error;
  }
  const workspace = docs.data.find(row => row.document_key === 'workspace');
  if (!workspace) return { ...result, ready: false };
  result.workspace = { revision: workspace.revision, history: history.parse(workspace.document.history) };
  const own = docs.data.find(row => row.document_key === preferencesKey(caller.memberId));
  if (own) result.member = { revision: own.revision, settings: preferencesSchema.parse(own.document) };
  if (id && project?.data) {
    const applicable = workspaceFor(result.workspace, project.data.created_at);
    result.workspace.history = applicable ? [applicable] : [];
    for (const scope of ['project', 'personal'] as const) {
      const key = keyFor(id, scope === 'personal' ? caller.memberId : undefined);
      const row = docs.data.find(item => item.document_key === key);
      if (row) result[scope] = { revision: row.revision, settings: viewSettingsSchema.parse(row.document) };
    }
  } else if (!isOwner) {
    result.workspace.history = result.workspace.history.slice(-1);
  } else if (canRead) {
    const overrides = await readAll<{ project_id: string; document: ViewSettings }>((from, to) =>
      service.from('project_experience').select('project_id, document, project:projects!inner(deleted_at)')
        .is('member_id', null).not('project_id', 'is', null).is('project.deleted_at', null)
        .order('project_id').range(from, to));
    result.overrides = overrides.filter(row => Object.keys(row.document.start ?? {}).length &&
      permitted(caller, row.project_id, mode)).map(row => row.project_id);
  }
  return result;
}

export async function writeExperience(service: SupabaseClient, caller: AgentCaller, write: ExperienceWrite) {
  if (write.scope === 'workspace') {
    assertPersonCaller(caller.access);
    assertOwnerCaller(caller.access, 'changes workspace project defaults');
    if (caller.scopes && !callerHolds(caller, 'settings.manage')) throw forbidden('Workspace settings permission required');
  } else if (write.scope === 'project' && !callerHolds(caller, 'projects.manage')) {
    throw forbidden('Only project managers can change shared views');
  }
  const projectId = 'projectId' in write ? parseProjectId(write.projectId) : undefined;
  const before = await readExperience(service, caller, projectId);
  if (!before.ready) throw new ApiError(409, 'MIGRATION_REQUIRED', 'Run the latest database migration first.');
  if (before[write.scope].revision !== write.revision) throw conflict(reload);
  const defaults = before.workspace.history.at(-1)?.defaults ?? compatibility;
  if (write.scope === 'personal' && !defaults.pins && write.settings.start) {
    const old = before.personal.settings.start;
    if (JSON.stringify(write.settings.start) !== JSON.stringify(old)) throw forbidden('Personal defaults are turned off');
  }
  // Preferences may be cleared while the workspace has turned them off, never set.
  if (write.scope === 'member' && !defaults.pins && write.settings.start) throw forbidden('Personal defaults are turned off');
  const next = publishExperience(before, write, new Date().toISOString());
  const member = write.scope === 'personal' || write.scope === 'member' ? caller.memberId : undefined;
  const { data, error } = await service.rpc('save_project_experience', {
    p_key: projectId ? keyFor(projectId, member) : member ? preferencesKey(member) : 'workspace',
    p_project: projectId ?? null,
    p_member: member ?? null,
    p_revision: write.revision,
    p_workspace_revision: before.workspace.revision,
    p_document: write.scope === 'workspace' ? { history: next.workspace.history } : write.settings,
  });
  if (error) throw error;
  if (!data) throw conflict(reload);
  return next;
}
