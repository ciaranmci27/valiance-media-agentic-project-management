import type { z } from 'zod';
import { scheduleAction } from '@/lib/project-plan';
import { uuid } from '@/lib/schemas/shared';
import { projectSchedule, taskScheduleHistory } from '@/lib/api/project-schedule';
import { withApi } from '@/lib/api/middleware';
import { badRequest } from '@/lib/api/errors';
import { logAudit } from '@/lib/api/audit';
import { parsePagination } from '@/lib/api/pagination';
import { paginated, success } from '@/lib/api/response';

export const GET = withApi(async ({ supabase, params, teamMemberId, access, scopes, searchParams }) => {
  const task = uuid.safeParse(searchParams.get('task_id'));
  if (!task.success) throw badRequest('A valid task_id is required.');
  const page = parsePagination(searchParams);
  const history = await taskScheduleHistory(supabase, { memberId: teamMemberId, access, scopes }, params.id, task.data.toLowerCase(), page);
  return paginated(history.entries, { page: page.page, limit: page.limit, total: history.total });
}, { permission: 'tasks.read' });

export const POST = withApi<z.output<typeof scheduleAction>>(async ({ supabase, params, teamMemberId, access, scopes, body, apiKeyId }) => {
  const result = await projectSchedule(supabase, { memberId: teamMemberId, access, scopes }, { ...body, project: params.id });
  if (body.action !== 'preview') {
    logAudit(supabase, {
      method: 'POST', endpoint: `/api/v1/projects/${params.id}/schedule`, entityType: 'project', entityId: params.id,
      apiKeyId, teamMemberId, requestBody: { action: body.action }, afterSnapshot: result, statusCode: 200,
    });
  }
  return success(result);
}, { permission: 'tasks.manage_all', schema: scheduleAction });
