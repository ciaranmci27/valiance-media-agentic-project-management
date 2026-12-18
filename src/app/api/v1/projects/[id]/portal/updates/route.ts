import { approvedDelivery, checkAssistantDelivery } from '@/lib/api/assistant-delivery';
import { withApi } from '@/lib/api/middleware';
import { paginated, created } from '@/lib/api/response';
import { createPortalUpdateSchema } from '@/lib/schemas';
import { insertPortalUpdate } from '@/lib/supabase/queries';
import { logAudit } from '@/lib/api/audit';
import { parsePagination, readPage } from '@/lib/api/pagination';
import { withDownloadUrls } from '@/lib/storage/sign-stored-file';

export const GET = withApi(async ({ supabase, params, searchParams }) => {
  const { id } = params;
  const { page, limit, offset } = parsePagination(searchParams);

  const { data, count, error } = await readPage(supabase
    .from('portal_updates')
    .select('*, portal_update_attachments(id, name, file_url, file_size, mime_type, uploaded_by, created_at)', { count: 'exact' })
    .eq('project_id', id)
    .is('deleted_at', null)
    .is('portal_update_attachments.deleted_at', null)
    .order('created_at', { ascending: false })
    .order('id'), { offset, limit });

  if (error) throw error;

  // Attachments are private: each download_url is a signed link that lasts an hour.
  const mapped = await Promise.all((data || []).map(async (u) => {
    const { portal_update_attachments, ...rest } = u;
    return { ...rest, attachments: await withDownloadUrls(supabase, portal_update_attachments || [], 3600) };
  }));

  return paginated(mapped, { page, limit, total: count || 0 });
}, { permission: 'portal.read' });

export const POST = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId, principalPersonal, principalId, approvedWriteId }) => {
  const { id } = params;
  if (principalPersonal) {
    await approvedDelivery(supabase, teamMemberId, principalId, approvedWriteId);
    await checkAssistantDelivery(supabase, `/api/v1/projects/${id}/portal/updates`, body);
  }
  const update = await insertPortalUpdate(supabase, {
    ...body,
    project_id: id,
    author_id: teamMemberId || null,
    pinned: false,
  }, principalPersonal ? approvedWriteId : undefined);
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/projects/${id}/portal/updates`, entityType: 'portal_update', entityId: update.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: update, statusCode: 201 });
  return created(update);
}, { schema: createPortalUpdateSchema, permission: 'portal.manage' });
