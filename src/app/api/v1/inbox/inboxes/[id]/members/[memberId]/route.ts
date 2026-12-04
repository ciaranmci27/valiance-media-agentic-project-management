import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { auditInboxSetup, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { removeInboxMemberById } from '@/lib/communications/inbox-members';

export const dynamic = 'force-dynamic';

type Params = { id: string; memberId: string };

/** Take a person (or agent) or a group out of a shared inbox, by their id: they stop reading and handling it. */
export const DELETE = withApi<unknown, Params>(async (ctx) => {
  const list = await inboxApi(() => removeInboxMemberById(inboxContextOf(ctx), ctx.params.id, ctx.params.memberId));
  auditInboxSetup(ctx, { method: 'DELETE', endpoint: `/api/v1/inbox/inboxes/${ctx.params.id}/members/${ctx.params.memberId}`, entityType: 'inbox', entityId: ctx.params.id, after: list });
  return success(list);
}, { permission: 'inbound_email.manage' });
