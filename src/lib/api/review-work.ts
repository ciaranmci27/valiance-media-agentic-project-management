import 'server-only';
import type { PermissionKey } from '@/lib/access-control';
import { formatInZone } from '@/lib/time-format';
import { LEAD_FIELD_DEFINITIONS } from '@/lib/types';
import { accessAllows, accessAllowsProject } from './access';
import type { QuestionsContext } from './questions';

export type WorkRef = 'task' | 'criterion' | 'comment' | 'file' | 'subtask' | 'taskTemplate' | 'templateVersion' | 'contact' | 'entityFile'
  | 'lead' | 'leadContact' | 'leadField' | 'interaction' | 'proposal' | 'reminder' | 'schedule' | 'asanaPerson';

type Label = { name: string; parent?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unique = (ids: (string | null)[]) => [...new Set(ids.filter((id): id is string => !!id))];

function holds(ctx: QuestionsContext, ...permissions: PermissionKey[]) {
  return permissions.some(p => accessAllows(ctx.access, p, ctx.channel)
    && (ctx.channel === 'app' || ctx.scopes?.includes(p)));
}

/** These reads use the service client. Check reach as well as existence outside Trash. */
async function projects(ctx: QuestionsContext, ids: string[]) {
  const allowed = ids.filter(id => accessAllowsProject(ctx.access, id, ctx.channel));
  if (!allowed.length) return new Set<string>();
  const { data } = await ctx.db.from('projects').select('id').in('id', allowed).is('deleted_at', null);
  return new Set((data ?? []).map(row => row.id));
}

type Task = { id: string; project_id: string; parent_task_id: string | null; title: string; created_by: string | null };
async function tasks(ctx: QuestionsContext, ids: string[]) {
  const full = holds(ctx, 'tasks.read', 'tasks.manage_all');
  if (!ids.length || (!full && !holds(ctx, 'tasks.read_assigned'))) return [];
  const { db, memberId } = ctx;
  const { data } = await db.from('tasks').select('id, project_id, parent_task_id, title, created_by')
    .in('id', ids).is('deleted_at', null);
  const rows = (data ?? []) as Task[];
  const parentIds = unique(rows.map(t => t.parent_task_id));
  const [live, parents] = await Promise.all([
    projects(ctx, unique(rows.map(t => t.project_id))),
    parentIds.length ? db.from('tasks').select('id, project_id, created_by').in('id', parentIds).is('deleted_at', null)
      : { data: [] },
  ]);
  const parentById = new Map((parents.data ?? []).map(p => [p.id, p]));
  const visible = rows.filter(t => live.has(t.project_id)
    && (!t.parent_task_id || parentById.get(t.parent_task_id)?.project_id === t.project_id));
  if (full || !visible.length) return visible;

  // Assigned-only readers also see a direct parent or child of their own
  // task. Never grant its siblings through that parent.
  const own = (t: { created_by: string | null; task_assignees?: { member_id: string }[] }) =>
    t.created_by === memberId || t.task_assignees?.some(a => a.member_id === memberId);
  const [assignments, children] = await Promise.all([
    db.from('task_assignees').select('task_id').eq('member_id', memberId).in('task_id', unique([...ids, ...parentIds])),
    db.from('tasks').select('parent_task_id, created_by, task_assignees(member_id)').in('parent_task_id', ids).is('deleted_at', null),
  ]);
  const assigned = new Set((assignments.data ?? []).map(a => a.task_id));
  const viaChild = new Set((children.data ?? []).filter(own).map(c => c.parent_task_id));
  return visible.filter(t => own(t) || assigned.has(t.id) || viaChild.has(t.id)
    || (t.parent_task_id && (assigned.has(t.parent_task_id) || parentById.get(t.parent_task_id)?.created_by === memberId)));
}

async function leads(ctx: QuestionsContext, ids: string[]) {
  const all = holds(ctx, 'leads.read_all');
  if (!ids.length || (!all && (!holds(ctx, 'leads.read') || ctx.access.principal_id))) return [];
  const { data } = await ctx.db.from('leads').select('id, name, assigned_to').in('id', ids).is('deleted_at', null);
  if (all || !data?.length) return data ?? [];
  const links = await ctx.db.from('lead_members').select('lead_id').eq('member_id', ctx.memberId).in('lead_id', ids);
  const linked = new Set((links.data ?? []).map(r => r.lead_id));
  return data.filter(r => r.assigned_to === ctx.memberId || linked.has(r.id));
}

async function contacts(ctx: QuestionsContext, ids: string[]) {
  const all = holds(ctx, 'contacts.read_all');
  if (!ids.length || (!all && !holds(ctx, 'contacts.read'))) return [];
  const { data } = await ctx.db.from('contacts').select('id, name').in('id', ids).is('deleted_at', null);
  if (all || !data?.length) return data ?? [];
  const links = await ctx.db.from('project_contacts').select('contact_id, project_id').in('contact_id', ids);
  const live = await projects(ctx, unique((links.data ?? []).map(r => r.project_id)));
  const linked = new Set((links.data ?? []).filter(r => live.has(r.project_id)).map(r => r.contact_id));
  return data.filter(r => linked.has(r.id));
}

async function templates(ctx: QuestionsContext, ids: string[]) {
  if (!ids.length || !holds(ctx, 'tasks.create', 'templates.manage')) return [];
  const { data } = await ctx.db.from('task_templates').select('id, name, project_id').in('id', ids).is('deleted_at', null);
  const live = await projects(ctx, unique((data ?? []).map(row => row.project_id)));
  return (data ?? []).filter(row => row.project_id === null || live.has(row.project_id));
}

/** One batch of path references. A parent is for the caller's path check only. */
export async function workNames(ctx: QuestionsContext, kind: WorkRef, ids: string[]): Promise<Map<string, Label>> {
  const result = new Map<string, Label>();
  const { db, access, memberId } = ctx;
  if (!memberId || !ids.length || ids.length > 100 || access.status !== 'active') return result;
  const pattern = kind === 'asanaPerson' ? /^\d{1,40}$/ : uuid;
  const requested = new Set(ids.filter(id => pattern.test(id)));
  if (!requested.size) return result;
  ids = [...requested];
  function add(id: string, raw: string | undefined, parent?: string) {
    const name = raw?.trim().replace(/\s+/g, ' ');
    if (!requested.has(id) || !name || uuid.test(name) || name === id) return;
    result.set(id, parent ? { name, parent } : { name });
  }

  switch (kind) {
    case 'task':
    case 'subtask':
      for (const row of await tasks(ctx, ids)) {
        if (kind === 'task') add(row.id, row.title);
        else if (row.parent_task_id) add(row.id, row.title, row.parent_task_id);
      }
      break;
    case 'criterion':
    case 'file':
    case 'comment': {
      if (!holds(ctx, 'tasks.read', 'tasks.read_assigned', 'tasks.manage_all')) break;
      if (kind === 'file' && !holds(ctx, 'files.read', 'files.manage')) break;
      // Comments can contain credentials. Identify the comment by the time
      // it was posted, without reading its body.
      const { data } = kind === 'comment'
        ? await db.from('task_comments').select('id, task_id, created_at').in('id', ids).is('deleted_at', null)
        : kind === 'criterion'
          ? await db.from('task_acceptance_criteria').select('id, task_id, criterion').in('id', ids)
          : await db.from('task_files').select('id, task_id, name').in('id', ids).is('deleted_at', null);
      const live = new Set((await tasks(ctx, unique((data ?? []).map(row => row.task_id)))).map(t => t.id));
      for (const row of data ?? []) {
        if (!live.has(row.task_id)) continue;
        const name = 'created_at' in row ? `Comment from ${formatInZone(row.created_at, undefined, 'UTC')} UTC`
          : 'criterion' in row ? row.criterion : row.name;
        add(row.id, name, row.task_id);
      }
      break;
    }
    case 'templateVersion':
      for (const version of ids) add(version, version);
      break;
    case 'taskTemplate':
      for (const row of await templates(ctx, ids)) add(row.id, row.name);
      break;
    case 'contact':
      for (const row of await contacts(ctx, ids)) add(row.id, row.name);
      break;
    case 'lead':
      for (const row of await leads(ctx, ids)) add(row.id, row.name);
      break;
    case 'leadContact':
    case 'leadField':
    case 'interaction':
    case 'proposal': {
      if (!holds(ctx, 'leads.read', 'leads.read_all')) break;
      const { data } = kind === 'leadContact'
        ? await db.from('lead_contacts').select('id, lead_id, contact_id').in('id', ids)
        : kind === 'leadField'
          ? await db.from('lead_fields').select('id, lead_id, field_key').in('id', ids).is('deleted_at', null)
          : kind === 'interaction'
            ? await db.from('lead_interactions').select('id, lead_id, title').in('id', ids).is('deleted_at', null)
            : await db.from('lead_proposals').select('id, lead_id, title').in('id', ids).is('deleted_at', null);
      const live = new Set((await leads(ctx, unique((data ?? []).map(row => row.lead_id)))).map(r => r.id));
      const links = (data ?? []).filter(r => live.has(r.lead_id));
      const people = await contacts(ctx, unique(links.flatMap(row => 'contact_id' in row ? [row.contact_id] : [])));
      const byId = new Map(people.map(row => [row.id, row.name]));
      for (const row of links) {
        const name = 'contact_id' in row ? byId.get(row.contact_id) : 'field_key' in row
          ? LEAD_FIELD_DEFINITIONS.find(def => def.key === row.field_key)?.label ?? row.field_key.replace(/_/g, ' ')
          : row.title;
        add(row.id, name, row.lead_id);
      }
      break;
    }
    case 'entityFile': {
      if (!holds(ctx, 'files.read')) break;
      const { data } = await db.from('entity_files').select('id, name, entity_type, entity_id').in('id', ids).is('deleted_at', null);
      const forType = (type: string) => unique((data ?? []).filter(r => r.entity_type === type).map(r => r.entity_id));
      const [projectIds, people, deals] = await Promise.all([
        projects(ctx, forType('project')), contacts(ctx, forType('contact')), leads(ctx, forType('lead')),
      ]);
      for (const row of data ?? []) {
        if ((row.entity_type === 'project' && projectIds.has(row.entity_id))
          || (row.entity_type === 'contact' && people.some(r => r.id === row.entity_id))
          || (row.entity_type === 'lead' && deals.some(r => r.id === row.entity_id))) add(row.id, row.name);
      }
      break;
    }
    case 'reminder': {
      if (!holds(ctx, 'reminders.manage_own')) break;
      const { data } = await db.from('reminders').select('id, title, owner_id, created_by, project_id, task_id')
        .in('id', ids).is('deleted_at', null);
      const projectIds = unique((data ?? []).map(r => r.project_id));
      const taskIds = unique((data ?? []).map(r => r.task_id));
      const [liveProjects, liveTasks] = await Promise.all([
        projectIds.length ? db.from('projects').select('id').in('id', projectIds).is('deleted_at', null) : { data: [] },
        taskIds.length ? db.from('tasks').select('id').in('id', taskIds).is('deleted_at', null) : { data: [] },
      ]);
      for (const row of data ?? []) {
        if (row.task_id && !liveTasks.data?.some(t => t.id === row.task_id)) continue;
        if (row.project_id && !liveProjects.data?.some(p => p.id === row.project_id)) continue;
        const own = !access.principal_id && (row.owner_id === memberId || row.created_by === memberId);
        if (own || (row.project_id && accessAllowsProject(access, row.project_id, ctx.channel))) add(row.id, row.title);
      }
      break;
    }
    case 'schedule': {
      if (!holds(ctx, 'tasks.read', 'tasks.read_assigned', 'tasks.create', 'templates.manage')) break;
      const { data } = await db.from('schedules').select('id, kind, task_id, template_id, project_id').in('id', ids).is('deleted_at', null);
      const live = await projects(ctx, unique((data ?? []).map(r => r.project_id)));
      const visible = (data ?? []).filter(r => live.has(r.project_id));
      const [repeats, runs] = await Promise.all([
        holds(ctx, 'tasks.read', 'tasks.read_assigned') ? tasks(ctx, unique(visible.map(r => r.task_id))) : [],
        templates(ctx, unique(visible.map(r => r.template_id))),
      ]);
      for (const row of visible) {
        if (row.kind === 'task') add(row.id, repeats.find(t => t.id === row.task_id)?.title);
        if (row.kind === 'template') add(row.id, runs.find(t => t.id === row.template_id)?.name);
      }
      break;
    }
    case 'asanaPerson': {
      if (!holds(ctx, 'data.import')) break;
      const { data } = await db.from('import_people').select('external_id, name').eq('source', 'asana').in('external_id', ids);
      for (const row of data ?? []) add(row.external_id, row.name);
      break;
    }
  }
  return result;
}
