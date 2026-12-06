import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { backupDownload } from '@/lib/api/ai-server-backups';

/**
 * A link to download one ready backup's encrypted file, valid for 5
 * minutes: { url, expires_at }. No instance check: a fresh server
 * downloads before it runs (runtime restore). Only the runtime's
 * BACKUP_PASSPHRASE opens the file; the app cannot.
 *
 * No MCP tool, on purpose: a runtime-contract route for an encrypted binary
 * the runtime alone moves, on a key that never acts as a person.
 *
 * Permission: agents.host, on the AI server key only (403 ai_server_key_only).
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, access, scopes, apiKeyId, teamMemberId }) =>
  NextResponse.json({ success: true, data: await backupDownload(supabase, { memberId: teamMemberId, access, scopes, apiKeyId }, params.id) },
    { headers: { 'Cache-Control': 'no-store' } }), { permission: 'agents.host' });
