import { withApi } from '@/lib/api/middleware';
import { paginated, created } from '@/lib/api/response';
import { createEntityFileSchema } from '@/lib/schemas';
import { badRequest, forbidden } from '@/lib/api/errors';
import { accessAllowsEntity } from '@/lib/api/access';
import { logAudit } from '@/lib/api/audit';
import { parsePagination, readPage } from '@/lib/api/pagination';
import { z } from 'zod';
import { withDownloadUrls } from '@/lib/storage/sign-stored-file';
import { keyHoldsAny } from '@/lib/api/event-feed';
import { sendGateRefusal } from '@/lib/api/write-gate';
import { announceEntityFile } from '@/lib/api/entity-file-notice';

const ENTITY_TYPES = ['lead', 'project', 'contact'] as const;

const postSchema = createEntityFileSchema.extend({
  entity_type: z.enum(ENTITY_TYPES),
  entity_id: z.string().uuid('Invalid entity ID'),
  // Tell the team, as the app does after an upload: needs notifications.send too.
  notify: z.boolean().optional(),
});

export const GET = withApi(async ({ supabase, searchParams, access, teamMemberId }) => {
  const { page, limit, offset } = parsePagination(searchParams);

  const entityType = searchParams.get('entity_type');
  const entityId = searchParams.get('entity_id');
  const visibility = searchParams.get('visibility');

  if (!entityType || !entityId) {
    throw badRequest('entity_type and entity_id query parameters are required');
  }

  if (!ENTITY_TYPES.some((type) => type === entityType)) {
    throw badRequest(`entity_type must be one of: ${ENTITY_TYPES.join(', ')}`);
  }

  if (visibility && visibility !== 'internal' && visibility !== 'external') {
    throw badRequest('visibility must be one of: internal, external');
  }
  if (!await accessAllowsEntity(supabase, access, teamMemberId, entityType, entityId, 'api')) {
    throw forbidden('Entity scope denied');
  }

  let query = supabase
    .from('entity_files')
    .select('*', { count: 'exact' })
    .eq('entity_type', entityType)
    .eq('entity_id', entityId)
    .is('deleted_at', null);

  if (visibility) {
    query = query.eq('visibility', visibility);
  }

  const { data, count, error } = await readPage(query
    .order('created_at', { ascending: false })
    .order('id'), { offset, limit });

  if (error) throw error;
  // Stored files are private: download_url is a signed link that lasts an hour.
  return paginated(await withDownloadUrls(supabase, data || [], 3600), { page, limit, total: count || 0 });
}, { permission: 'files.read' });

/**
 * Records a file on a project, lead or contact under the key's member.
 * notify: true also tells the team (every active member who can open it,
 * never the uploader) in plain words composed here, as the app does after an
 * upload: it needs notifications.send as well (403 otherwise, before anything
 * is written), and an agent's notice counts against its send_rate_per_minute
 * (429 send_rate_limited, nothing written). Answers the file, with notified.
 */
export const POST = withApi(async ({ supabase, body, apiKeyId, teamMemberId, access, scopes }) => {
  const { notify, ...entry } = body as z.infer<typeof postSchema>;
  if (notify === true && !keyHoldsAny(access, scopes, ['notifications.send'])) {
    throw forbidden('notify needs notifications.send on this key and its member', {
      reason: 'missing_permission', needs: 'notifications.send',
      hint: 'Add the file without notify, or add notifications.send to the key.',
    });
  }
  if (!await accessAllowsEntity(supabase, access, teamMemberId, entry.entity_type, entry.entity_id, 'api')) {
    throw forbidden('Entity scope denied');
  }
  if (notify === true && access.role === 'agent') {
    const limited = await sendGateRefusal(supabase, teamMemberId);
    if (limited) throw limited;
  }

  const { data, error } = await supabase
    .from('entity_files')
    .insert({
      entity_type: entry.entity_type,
      entity_id: entry.entity_id,
      name: entry.name,
      file_url: entry.file_url,
      file_size: entry.file_size,
      mime_type: entry.mime_type,
      visibility: entry.visibility || 'internal',
      uploaded_by: teamMemberId,
    })
    .select()
    .single();

  if (error) throw error;

  const answer = notify === true
    ? { ...data, notified: await announceEntityFile(supabase, { entity_type: entry.entity_type, entity_id: entry.entity_id, uploaded_by: teamMemberId })
      .then((result) => result.notified)
      .catch((noticeError) => {
        console.error(`[entity-files] the notice for file ${data.id} failed:`, noticeError);
        return 0;
      }) }
    : data;

  logAudit(supabase, {
    method: 'POST',
    endpoint: '/api/v1/entity-files',
    entityType: 'entity_file',
    entityId: data.id,
    apiKeyId,
    teamMemberId,
    requestBody: body,
    afterSnapshot: answer,
    statusCode: 201,
  });

  return created(answer);
}, { schema: postSchema, permission: 'files.upload' });
