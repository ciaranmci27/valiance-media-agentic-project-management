import { insertAuditRows } from '@/lib/api/audit';
import { afterResponse } from '@/lib/api/after-response';
import { readWorkspaceBody } from '@/lib/api/workspace-route';
import { importRoute } from '@/lib/import/asana/session-route';
import { removeAsanaToken, saveAsanaToken } from '@/lib/import/asana/service';
import { tokenSchema } from '@/lib/import/asana/route-helpers';
import type { SupabaseClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

function audit(service: SupabaseClient, memberId: string, method: 'PUT' | 'DELETE') {
  afterResponse('asana token audit', async () => {
    const { error } = await insertAuditRows(service, {
      method, endpoint: '/api/workspace/imports/asana/token', entity_type: 'workspace_secrets', team_member_id: memberId,
      // The name only: the token never reaches the audit log.
      request_body: { name: 'asana_token' }, before_snapshot: null, after_snapshot: null, status_code: 200, via: 'app',
    });
    if (error) throw error;
  });
}

/** Saves the Asana token after Asana accepts it, encrypted with the app key. Never answered back. */
export async function PUT(request: Request) {
  return importRoute(request, async ({ service, memberId }) => {
    const body = await readWorkspaceBody(request, tokenSchema);
    const status = await saveAsanaToken(service, body.token, memberId);
    audit(service, memberId, 'PUT');
    return status;
  });
}

export async function DELETE(request: Request) {
  return importRoute(request, async ({ service, memberId }) => {
    const status = await removeAsanaToken(service);
    audit(service, memberId, 'DELETE');
    return status;
  });
}
