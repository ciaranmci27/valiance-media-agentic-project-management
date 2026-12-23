import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { updateProjectContactSchema } from '@/lib/schemas';
import { notFound } from '@/lib/api/errors';
import { updateProjectContact, removeProjectContact } from '@/lib/supabase/queries';
import { logAudit } from '@/lib/api/audit';
import { isUuid } from '@/lib/agent-telemetry-ingest';

/** Which link the path names: by the link's own id, or by the contact's id. */
function linkFilter(contactId: string) {
  if (!isUuid(contactId)) throw notFound('Project contact');
  return `id.eq.${contactId},contact_id.eq.${contactId}`;
}

export const GET = withApi(async ({ supabase, params }) => {
  const { id, contactId } = params as any;
  const { data, error } = await supabase
    .from('project_contacts')
    .select('*, contact:contacts!inner(*)')
    .or(linkFilter(contactId))
    .eq('project_id', id)
    .is('contact.deleted_at', null)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw notFound('Project contact');
  return success(data);
}, { permission: 'contacts.read' });

export const PATCH = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId }) => {
  const { id, contactId } = params as any;
  // A link to a contact in Trash reads as missing and stays as it is, so a
  // restore of the contact brings it back.
  const { data: before } = await supabase
    .from('project_contacts')
    .select('*, contact:contacts!inner(id)')
    .or(linkFilter(contactId))
    .eq('project_id', id)
    .is('contact.deleted_at', null)
    .maybeSingle();
  if (!before) throw notFound('Project contact');
  delete (before as { contact?: unknown }).contact;
  const pc = await updateProjectContact(supabase, before.id, id, body as any);
  logAudit(supabase, { method: 'PATCH', endpoint: `/api/v1/projects/${id}/contacts/${contactId}`, entityType: 'project_contact', entityId: before.id, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: pc, statusCode: 200 });
  return success(pc);
}, { schema: updateProjectContactSchema, permission: 'contacts.manage' });

export const DELETE = withApi(async ({ supabase, params, apiKeyId, teamMemberId }) => {
  const { id, contactId } = params as any;
  // A link to a contact in Trash reads as missing and stays as it is, so a
  // restore of the contact brings it back.
  const { data: before } = await supabase
    .from('project_contacts')
    .select('*, contact:contacts!inner(id)')
    .or(linkFilter(contactId))
    .eq('project_id', id)
    .is('contact.deleted_at', null)
    .maybeSingle();
  if (!before) throw notFound('Project contact');
  delete (before as { contact?: unknown }).contact;
  await removeProjectContact(supabase, before.id);
  logAudit(supabase, { method: 'DELETE', endpoint: `/api/v1/projects/${id}/contacts/${contactId}`, entityType: 'project_contact', entityId: before.id, apiKeyId, teamMemberId, beforeSnapshot: before, statusCode: 200 });
  return success({ deleted: true });
}, { permission: 'contacts.manage' });
