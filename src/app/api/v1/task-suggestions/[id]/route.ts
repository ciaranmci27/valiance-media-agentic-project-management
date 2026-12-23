import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { updateSuggestionSchema } from '@/lib/schemas';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { forbidden, notFound } from '@/lib/api/errors';
import { patchTaskSuggestion } from '@/lib/supabase/queries';
import { logAudit } from '@/lib/api/audit';
import { accessAllows, accessAllowsProject } from '@/lib/api/access';
import { assertSuggestionEmailReadable, ownMetadata } from '@/lib/api/suggestion-email';

export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, access }) => {
  requireAgentsEnabled(access);

  const { data, error } = await supabase
    .from('task_suggestions')
    .select('*')
    .eq('id', params.id)
    .maybeSingle();

  if (error || !data) throw notFound('Suggestion');
  // A suggestion in a project in Trash is out of reach with it.
  const { data: liveProject } = await supabase.from('projects').select('id').eq('id', data.project_id).is('deleted_at', null).maybeSingle();
  if (!liveProject) throw notFound('Suggestion');
  if (!accessAllowsProject(access, data.project_id, 'api')) throw forbidden('Project scope denied');
  return success(data);
}, { permission: ['suggestions.create', 'suggestions.manage'] });

export const PATCH = withApi<any, { id: string }>(async ({ supabase, params, body, apiKeyId, teamMemberId, access, scopes }) => {
  requireAgentsEnabled(access);

  const { data: before } = await supabase
    .from('task_suggestions')
    .select('*')
    .eq('id', params.id)
    .maybeSingle();
  if (!before) throw notFound('Suggestion');
  // A suggestion in a project in Trash is out of reach with it.
  const { data: liveProject } = await supabase.from('projects').select('id').eq('id', before.project_id).is('deleted_at', null).maybeSingle();
  if (!liveProject) throw notFound('Suggestion');
  if (!accessAllowsProject(access, before.project_id, 'api')) throw forbidden('Project scope denied');
  const canReview = scopes.includes('suggestions.manage')
    && accessAllows(access, 'suggestions.manage', 'api');
  if (!canReview && before.proposed_by !== teamMemberId) {
    throw forbidden('This API key can only update its own suggestions');
  }

  // A new email named in metadata must be one the key reads (approval links it).
  const named = (body?.metadata as Record<string, unknown> | undefined)?.message_id;
  if (body?.metadata && named !== (before.metadata as Record<string, unknown> | null)?.message_id) {
    await assertSuggestionEmailReadable(supabase, { memberId: teamMemberId, access, metadata: body.metadata });
  }

  const updated = await patchTaskSuggestion(supabase, params.id,
    body?.metadata ? { ...body, metadata: ownMetadata(body.metadata, before.metadata) } : body);

  logAudit(supabase, {
    method: 'PATCH',
    endpoint: `/api/v1/task-suggestions/${params.id}`,
    entityType: 'suggestion',
    entityId: params.id,
    apiKeyId,
    teamMemberId,
    requestBody: body,
    beforeSnapshot: before,
    afterSnapshot: updated,
    statusCode: 200,
  });

  return success(updated);
}, { schema: updateSuggestionSchema, permission: ['suggestions.create', 'suggestions.manage'] });
