import { withApi } from '@/lib/api/middleware';
import { paginated } from '@/lib/api/response';
import { parsePagination } from '@/lib/api/pagination';
import { badRequest } from '@/lib/api/errors';
import { assertUuid, inboxScope } from '@/lib/communications/agent-access';
import { listMessages } from '@/lib/communications/agent-read';
import { handledParam, narrowToHandled } from '@/lib/communications/inbox-handlers';
import { AGENT_MESSAGE_STATUSES } from '@/lib/communications/schemas';

export const dynamic = 'force-dynamic';

/**
 * Inbox email, newest first, without bodies, from the inboxes the key's
 * member can read (or the one inbox_id names); handled=me keeps only the
 * inboxes it handles, directly or through a group. Read only; nothing here sends.
 */
export const GET = withApi(async ({ supabase, searchParams, teamMemberId, access }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const inboxIds = await narrowToHandled(supabase, teamMemberId, await inboxScope(supabase, teamMemberId, access, searchParams.get('inbox_id')), handledParam(searchParams));
  const status = searchParams.get('status');
  if (status && !(AGENT_MESSAGE_STATUSES as readonly string[]).includes(status)) {
    throw badRequest(`status must be one of ${AGENT_MESSAGE_STATUSES.join(', ')}`);
  }
  const projectParam = searchParams.get('project_id');
  const projectId = projectParam ? assertUuid(projectParam, 'project_id') : null;
  const { data, total } = await listMessages(supabase, inboxIds, { status, projectId }, { offset, limit }, access, teamMemberId);
  return paginated(data, { page, limit, total });
}, { permission: 'inbound_email.read' });
