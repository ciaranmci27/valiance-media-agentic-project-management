import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { completeBackup } from '@/lib/api/ai-server-backups';

/**
 * The AI server says its backup upload is done. The file must be in
 * storage with exactly the size it was started with, else 422
 * upload_missing or size_mismatch and the upload is dropped (start a new
 * one). Marks it ready and answers the backup row; older backups past 7
 * daily and 4 weekly are deleted after the answer. X-Runtime-Instance is
 * required (409 instance_required) and must be the runtime on this key.
 *
 * No MCP tool, on purpose: a runtime-contract route for an encrypted binary
 * the runtime alone moves, on a key that never acts as a person.
 *
 * Permission: agents.host, on the AI server key only (403 ai_server_key_only).
 */
export const POST = withApi<unknown, { id: string }>(async ({ supabase, params, access, scopes, apiKeyId, teamMemberId, headers }) =>
  success(await completeBackup(supabase, { memberId: teamMemberId, access, scopes, apiKeyId }, headers.get('x-runtime-instance'), params.id)), { permission: 'agents.host' });
