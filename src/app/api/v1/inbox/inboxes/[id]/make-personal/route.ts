import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertOwnerCaller } from '@/lib/api/people-only';
import { inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { makeInboxPersonal } from '@/lib/communications/inbox-settings-service';
import { makeInboxPersonalSchema, type MakeInboxPersonalRequest } from '@/lib/communications/schemas';

export const dynamic = 'force-dynamic';

type Params = { id: string };

/**
 * Makes a shared inbox someone's personal inbox ({ person_id }), as Settings >
 * Email does: only while everyone who reads it is that person or one of
 * their own agents (409 would_lose_access names the others). Its mail,
 * addresses and switches stay; its default assignee, default project and
 * decision recipient go. It cannot be undone from the app. Answers its
 * health, as an Owner sees someone's personal inbox. An Owner's key only.
 *
 * Permission: inbound_email.manage, by an Owner.
 */
export const POST = withApi<MakeInboxPersonalRequest, Params>(async (ctx) => {
  assertOwnerCaller(ctx.access, "makes a shared inbox someone's personal inbox");
  const endpoint = `/api/v1/inbox/inboxes/${ctx.params.id}/make-personal`;
  return success(await inboxApi(() => makeInboxPersonal(inboxContextOf(ctx), ctx.params.id, ctx.body.person_id, { endpoint, apiKeyId: ctx.apiKeyId })));
}, { schema: makeInboxPersonalSchema, permission: 'inbound_email.manage' });
