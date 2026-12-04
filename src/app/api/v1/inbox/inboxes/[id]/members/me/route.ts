import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { auditInboxSetup, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { addMeToInbox } from '@/lib/communications/inbox-members';
import { assertPersonCaller } from '@/lib/api/people-only';

export const dynamic = 'force-dynamic';

type Params = { id: string };

/** Add me: an Owner's key joins its Owner to a shared inbox as a member (a handler stays one). Anyone else is 403 self_add. */
export const POST = withApi<unknown, Params>(async (ctx) => {
  // An Owner joins in person; an agent never adds itself to a shared inbox.
  assertPersonCaller(ctx.access);
  const list = await inboxApi(() => addMeToInbox(inboxContextOf(ctx), ctx.params.id));
  auditInboxSetup(ctx, { method: 'POST', endpoint: `/api/v1/inbox/inboxes/${ctx.params.id}/members/me`, entityType: 'inbox', entityId: ctx.params.id, after: list });
  return success(list);
}, { permission: 'inbound_email.manage' });
