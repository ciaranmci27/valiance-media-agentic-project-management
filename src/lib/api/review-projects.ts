import type { PermissionKey } from '@/lib/access-control';
import { formatInZone } from '@/lib/time-format';
import { accessAllowsProject } from './access';
import { callerHolds } from './agent-owners';
import type { QuestionsContext } from './questions';

export type ProjectRef = 'project' | 'projectContact' | 'projectNote' | 'credential' | 'goal' | 'rate' | 'initiative'
  | 'entry' | 'invoice' | 'payment' | 'update' | 'attachment' | 'time' | 'retainer';

type Project = { id: string; deleted_at: string | null };
type Row = {
  id: string;
  project?: Project;
  parent?: { id: string; project: Project; currency?: string };
  project_id?: string;
  contact?: { name: string };
  name?: string;
  title?: string;
  label?: string;
  category?: string;
  created_at?: string;
  hourly_rate?: number;
  effective_at?: string;
  invoice_number?: string;
  amount?: number;
  paid_date?: string;
  start_time?: string;
};

/** One batch per reference kind. Each query checks the immediate parent. For
 * a nested record, the same read also returns the owning project's Trash state. */
export async function projectNames(ctx: QuestionsContext, kind: ProjectRef, ids: string[]): Promise<Map<string, { name: string; parent?: string | string[] }>> {
  const names = new Map<string, { name: string; parent?: string | string[] }>();
  if (!ids.length) return names;
  const { db, access, channel, memberId } = ctx;
  const caller = { memberId, access, scopes: channel === 'app' ? null : ctx.scopes ?? [] };
  const has = (permission: PermissionKey) => callerHolds(caller, permission);
  const reachable = (id: string) => accessAllowsProject(access, id, channel);
  const readsProjects = has('projects.read') || has('projects.read_all');
  const nested = kind === 'payment' || kind === 'entry' || kind === 'attachment';

  async function read(query: PromiseLike<{ data: unknown; error: unknown }>, label: (row: Row) => string | undefined) {
    const { data, error } = await query;
    if (error || !Array.isArray(data)) return;
    for (const row of data as Row[]) {
      const project = nested ? row.parent?.project : row.project;
      if (kind !== 'project' && (!project || !reachable(project.id))) continue;
      if (nested && project?.deleted_at !== null) continue;
      if (kind === 'entry' && row.project_id !== project?.id) continue;
      const name = label(row)?.trim();
      if (!name) continue; // write-reviews decides what may be shown
      const parent = kind === 'project' ? undefined : nested ? row.parent?.id : project?.id;
      if (kind !== 'project' && !parent) continue;
      names.set(row.id, { name, ...(parent ? { parent } : {}) });
    }
  }

  switch (kind) {
    case 'project': {
      const allowed = ids.filter(reachable);
      if (readsProjects && allowed.length) await read(db.from('projects').select('id, name')
        .in('id', allowed).is('deleted_at', null), r => r.name);
      break;
    }
    case 'projectContact':
      if (has('contacts.read')) await read(db.from('project_contacts').select('id, project:projects!inner(id), contact:contacts!inner(name)')
        .in('id', ids).is('project.deleted_at', null).is('contact.deleted_at', null), r => r.contact?.name);
      // The route also takes the contact's own id, which may be linked to several projects.
      if (has('contacts.read')) {
        const { data } = await db.from('project_contacts').select('contact_id, project_id, project:projects!inner(id), contact:contacts!inner(name)')
          .in('contact_id', ids).is('project.deleted_at', null).is('contact.deleted_at', null);
        for (const row of (data ?? []) as unknown as { contact_id: string; project_id: string; contact: { name: string } }[]) {
          if (!reachable(row.project_id)) continue;
          names.set(row.contact_id, { name: row.contact.name, parent: [names.get(row.contact_id)?.parent ?? [], row.project_id].flat() });
        }
      }
      break;
    case 'projectNote':
      // No note body, file path or context from a different scope in an approval.
      if (has('project_context.read')) await read(db.from('project_context').select('id, category, created_at, project:projects!inner(id)')
        .in('id', ids).eq('scope_type', 'project').eq('is_active', true).is('project.deleted_at', null),
        r => r.category && r.created_at ? `${r.category.replace(/_/g, ' ')} · ${formatInZone(r.created_at)}` : undefined);
      break;
    case 'credential': {
      const manages = has('credentials.manage');
      if (!has('credentials.reveal_shared') && !(channel === 'app' && manages)) break;
      let allowed = ids;
      if (!manages) {
        const { data, error } = await db.from('project_credential_members').select('credential_id')
          .eq('member_id', memberId).in('credential_id', ids);
        if (error || !data?.length) break;
        allowed = data.map(r => r.credential_id);
      }
      await read(db.from('project_credentials').select('id, label, project:projects!inner(id)')
        .in('id', allowed).is('deleted_at', null).is('project.deleted_at', null), r => r.label);
      break;
    }
    case 'goal':
      if (has('goals.read')) await read(db.from('project_goals').select('id, title, project:projects!inner(id)')
        .in('id', ids).is('archived_at', null).is('project.deleted_at', null), r => r.title);
      break;
    case 'rate':
      if (has('billing.manage')) await read(db.from('project_hourly_rates').select('id, hourly_rate, effective_at, project:projects!inner(id)')
        .in('id', ids).is('deleted_at', null).is('project.deleted_at', null),
        r => r.effective_at && r.hourly_rate != null ? `${Number(r.hourly_rate).toFixed(2)} per hour from ${formatInZone(r.effective_at)}` : undefined);
      break;
    case 'initiative':
      if (readsProjects) await read(db.from('initiatives').select('id, name, project:projects!inner(id)')
        .in('id', ids).is('deleted_at', null).is('project.deleted_at', null), r => r.name);
      break;
    case 'entry':
      if (access.role !== 'guest' && has('initiatives.read')) await read(db.from('initiative_entries')
        .select('id, title, project_id, parent:initiatives!inner(id, project:projects!inner(id, deleted_at))')
        .in('id', ids).is('deleted_at', null).is('parent.deleted_at', null), r => r.title);
      break;
    case 'invoice':
      if (has('invoices.read')) await read(db.from('project_invoices').select('id, invoice_number, project:projects!inner(id)')
        .in('id', ids).is('deleted_at', null).is('project.deleted_at', null), r => r.invoice_number);
      break;
    case 'payment':
      if (has('invoices.read')) await read(db.from('invoice_payments')
        .select('id, amount, paid_date, parent:project_invoices!inner(id, currency, project:projects!inner(id, deleted_at))')
        .in('id', ids).is('deleted_at', null).is('parent.deleted_at', null),
        r => r.parent?.currency && r.paid_date && r.amount != null ? `${r.parent.currency} ${Number(r.amount).toFixed(2)} on ${r.paid_date}` : undefined);
      break;
    case 'update':
      if (has('portal.read')) await read(db.from('portal_updates').select('id, title, project:projects!inner(id)')
        .in('id', ids).is('deleted_at', null).is('project.deleted_at', null), r => r.title);
      break;
    case 'attachment':
      if (has('portal.read')) await read(db.from('portal_update_attachments')
        .select('id, name, parent:portal_updates!inner(id, project:projects!inner(id, deleted_at))')
        .in('id', ids).is('deleted_at', null).is('parent.deleted_at', null), r => r.name);
      break;
    case 'time': {
      const all = has('time.read_all') || (channel === 'app' && has('time.manage_all'));
      if (!all && !has('time.manage_own') && !has('time.manage_all')) break;
      const query = db.from('project_time_entries').select('id, start_time, project:projects!inner(id)')
        .in('id', ids).is('deleted_at', null).is('project.deleted_at', null);
      await read(all ? query : query.eq('member_id', memberId), r => r.start_time && formatInZone(r.start_time));
      break;
    }
    case 'retainer':
      if (has('invoices.read')) await read(db.from('project_retainers').select('id, name, project:projects!inner(id)')
        .in('id', ids).is('deleted_at', null).is('project.deleted_at', null), r => r.name);
      break;
  }
  return names;
}
