import type { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { badRequest } from '@/lib/api/errors';
import { logAudit } from '@/lib/api/audit';
import { apiNotificationScope, doneSchema, setNotificationsDone } from '@/lib/api/notifications';

export const dynamic = 'force-dynamic';

/**
 * Marks the key's own member's notifications done ({ ids, done: true }, done
 * implies read), not done again ({ ids, done: false }), or every open
 * Update done ({ all: true }), as the Notifications page does. Receipts (a
 * question or approval waiting in Needs you) are left as they are by all.
 * Answers { updated }. 503 database_update_needed before 20261127000700.
 * ?scope=team or agents narrows all and group_key to one home's notices
 * (ids are taken as given); left out, all, as before.
 */
export const POST = withApi<z.infer<typeof doneSchema>>(async ({ supabase, body, apiKeyId, teamMemberId, searchParams }) => {
  if (!teamMemberId) throw badRequest('API key must be linked to a team member to access notifications');
  const scope = apiNotificationScope(searchParams.get('scope'));
  const result = await setNotificationsDone(supabase, teamMemberId, body, scope);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/notifications/done', entityType: 'notification', apiKeyId, teamMemberId, requestBody: scope === 'all' ? body : { ...body, scope }, afterSnapshot: result, statusCode: 200 });
  return success(result);
}, { schema: doneSchema, permission: 'notifications.manage_own' });
