import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { auditInboxSetup, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { listInboxMembers, setInboxMember } from '@/lib/communications/inbox-members';
import { inboxMemberSchema, type InboxMemberRequest } from '@/lib/communications/schemas';

export const dynamic = 'force-dynamic';

type Params = { id: string };

/**
 * A shared inbox's members, as Settings > Email shows them: people and groups,
 * each a member (reads) or a handler (also acts on its mail). For whoever
 * manages shared inboxes, and for the inbox's own members.
 */
export const GET = withApi<unknown, Params>(async (ctx) => success(await inboxApi(() => listInboxMembers(inboxContextOf(ctx), ctx.params.id))),
  { permission: ['inbound_email.manage', 'inbound_email.read'] });

/**
 * Add a person (or agent) or a group, or change their role: { member_id or
 * group_id, role: member | handler }. Managing shared inboxes is not reading
 * them: only an Owner adds themselves (403 self_add). A personal inbox is 409.
 */
export const POST = withApi<InboxMemberRequest, Params>(async (ctx) => {
  const list = await inboxApi(() => setInboxMember(inboxContextOf(ctx), ctx.params.id, ctx.body));
  auditInboxSetup(ctx, { method: 'POST', endpoint: `/api/v1/inbox/inboxes/${ctx.params.id}/members`, entityType: 'inbox', entityId: ctx.params.id, body: ctx.body, after: list });
  return success(list);
}, { schema: inboxMemberSchema, permission: 'inbound_email.manage' });
