import type { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { assertPersonCaller } from '@/lib/api/people-only';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { autonomyView, setAutonomy, setAutonomySchema } from '@/lib/api/autonomy';

export const dynamic = 'force-dynamic';

/**
 * How much an agent asks before it changes things: its level (ask_all,
 * ask_risky, autonomous), who set it and when, the classes it asks for, the
 * levels the caller may choose (may_set), whether the caller may request
 * full autonomy, an open request, its approved writes in the last 30 days by
 * class, and the Trust more hint for its managers.
 *
 * Permission: team.read, with the AI agents module on. Another person's
 * assistant reads as missing (404) unless you manage it.
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, access, scopes, teamMemberId }) => {
  return success(await autonomyView(supabase, { memberId: teamMemberId, access, channel: 'api', scopes }, params.id));
}, { permission: 'team.read' });

/**
 * Sets an agent's level. Anyone who manages it sets ask_all or ask_risky
 * (403 not_your_agent otherwise); autonomous needs agents.autonomy on the
 * key and the member (403 autonomy_needs_permission). People only: an
 * agent's key is refused (403 people_only), so an agent never raises its own
 * autonomy. 503 migration_pending before the database update. Answers the view.
 *
 * Permission: team.read (who may set what is decided inside).
 */
export const PUT = withApi<z.infer<typeof setAutonomySchema>, { id: string }>(async ({ supabase, params, body, access, scopes, apiKeyId, teamMemberId }) => {
  assertPersonCaller(access);
  const { before, view } = await setAutonomy(supabase, { memberId: teamMemberId, access, channel: 'api', scopes }, params.id, body.level);
  logAudit(supabase, {
    method: 'PUT', endpoint: `/api/v1/agents/${params.id}/autonomy`, entityType: 'team_member', entityId: params.id, apiKeyId, teamMemberId,
    requestBody: body, beforeSnapshot: { autonomy: before }, afterSnapshot: { autonomy: view.level }, statusCode: 200,
  });
  return success(view);
}, { schema: setAutonomySchema, permission: 'team.read' });
