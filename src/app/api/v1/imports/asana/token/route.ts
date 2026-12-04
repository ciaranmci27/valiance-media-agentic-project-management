import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { getServiceClient } from '@/lib/api/supabase-service';
import { removeAsanaToken, saveAsanaToken } from '@/lib/import/asana/service';
import { tokenSchema } from '@/lib/import/asana/route-helpers';

export const dynamic = 'force-dynamic';

/**
 * The Asana token an import reads with. A secret, so only a person sets or
 * removes it, never an agent (403 people_only), and there is no MCP tool:
 * a token never passes through an AI model. It is checked with Asana, then
 * saved encrypted with the app key; it is never answered or logged.
 */
export const PUT = withApi<{ token: string }>(async ({ access, body, apiKeyId, teamMemberId }) => {
  assertPersonCaller(access);
  const service = getServiceClient();
  const status = await saveAsanaToken(service, body.token, teamMemberId);
  // The audit row names the change only: the token never reaches the log.
  logAudit(service, { method: 'PUT', endpoint: '/api/v1/imports/asana/token', entityType: 'workspace_secrets', apiKeyId, teamMemberId, requestBody: { name: 'asana_token' }, statusCode: 200 });
  return success(status);
}, { schema: tokenSchema, permission: 'data.import' });

export const DELETE = withApi(async ({ access, apiKeyId, teamMemberId }) => {
  assertPersonCaller(access);
  const service = getServiceClient();
  const status = await removeAsanaToken(service);
  logAudit(service, { method: 'DELETE', endpoint: '/api/v1/imports/asana/token', entityType: 'workspace_secrets', apiKeyId, teamMemberId, requestBody: { name: 'asana_token' }, statusCode: 200 });
  return success(status);
}, { permission: 'data.import' });
