import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { listBackups, startBackup, startBackupSchema, type StartBackupInput } from '@/lib/api/ai-server-backups';

/**
 * The AI server's encrypted backups (docs/agents/runtime.md, Backups).
 *
 * No MCP tool, on purpose: this is a runtime-contract route that moves an
 * encrypted binary for the runtime alone, on a key that never acts as a
 * person, like the heartbeat and key collect. People and agents read the
 * backup state through GET /api/v1/ai-server/status (get_ai_server_status).
 *
 * Permission: agents.host, on the AI server key only (403 ai_server_key_only),
 * with the AI agents module on.
 */

/**
 * The ready backups, newest first: [{ id, created_at, size_bytes, format,
 * runtime_version }]. No instance check: a fresh server lists them to restore
 * before it runs.
 */
export const GET = withApi(async ({ supabase, access, scopes, apiKeyId, teamMemberId }) =>
  success(await listBackups(supabase, { memberId: teamMemberId, access, scopes, apiKeyId })), { permission: 'agents.host' });

/**
 * Start a backup: { size_bytes, format?, runtime_version? } answers a
 * two-hour signed link to PUT the encrypted file to: { backup_id,
 * upload_url, token, expires_at, max_bytes } (201). Then POST
 * .../backups/{id}/complete. 413 backup_too_large over 50 MB, 429
 * too_many_uploads with 3 not completed, 409 instance_required without
 * X-Runtime-Instance, 409 runtime_already_connected from another runtime.
 */
export const POST = withApi<StartBackupInput>(async ({ supabase, body, access, scopes, apiKeyId, teamMemberId, headers }) => {
  const link = await startBackup(supabase, { memberId: teamMemberId, access, scopes, apiKeyId }, headers.get('x-runtime-instance'), body);
  return NextResponse.json({ success: true, data: link }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}, { schema: startBackupSchema, permission: 'agents.host', returnsSecret: true });
