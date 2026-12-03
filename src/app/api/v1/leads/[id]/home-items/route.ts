import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { leadHomeItems, moveLeadHomeItems } from '@/lib/api/lead-home-items';

export const dynamic = 'force-dynamic';

const moveSchema = z.object({ project_id: z.string().uuid('project_id must be a UUID') }).strict();

/**
 * A lead's work waiting on the workspace's home project (lead-home-items.ts):
 * open tasks and reminders there linked to the lead's conversations. GET
 * answers { home_project, tasks, reminders }; POST { project_id } moves them
 * to that project (usually the one convert_lead made), each task through the
 * one task move, and answers { project_id, moved_tasks, moved_reminders,
 * skipped,
 * skipped_reminders }. Both need the home project open; reminders move only
 * when the key and its member hold reminders.manage_own.
 */
// Only someone who can open the home project sees its work (empty otherwise).
export const GET = withApi(async ({ supabase, params, access, scopes }) => success(await leadHomeItems(supabase, params.id, { access, channel: 'api', scopes })), { permission: 'leads.read' });

export const POST = withApi<z.infer<typeof moveSchema>>(async ({ supabase, params, body, access, scopes, teamMemberId, apiKeyId }) => {
  const result = await moveLeadHomeItems({ db: supabase, access, memberId: teamMemberId, channel: 'api', scopes }, params.id, body.project_id);
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/leads/${params.id}/home-items`, entityType: 'lead', entityId: params.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: result, statusCode: 200 });
  return success(result);
}, { schema: moveSchema, permission: 'leads.manage' });
