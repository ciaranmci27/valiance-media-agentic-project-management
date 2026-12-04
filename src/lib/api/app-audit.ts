import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { insertAuditRows } from '@/lib/api/audit';
import { afterResponse } from '@/lib/api/after-response';

/**
 * Records a signed-in member's write from a screen in the audit log (via
 * app), as a key's write is (logAudit): the same row, written after the
 * response so the screen stays fast.
 */
export function auditAppWrite(
  service: SupabaseClient,
  memberId: string,
  entry: { method: string; endpoint: string; entityType: string; entityId?: string | null; body?: unknown; before?: unknown; after?: unknown; statusCode?: number },
): void {
  afterResponse(`${entry.entityType} audit`, async () => {
    const { error } = await insertAuditRows(service, {
      method: entry.method,
      endpoint: entry.endpoint,
      entity_type: entry.entityType,
      entity_id: entry.entityId ?? null,
      team_member_id: memberId,
      request_body: entry.body ?? null,
      before_snapshot: entry.before ?? null,
      after_snapshot: entry.after ?? null,
      status_code: entry.statusCode ?? 200,
      via: 'app',
    });
    if (error) throw error;
  });
}
