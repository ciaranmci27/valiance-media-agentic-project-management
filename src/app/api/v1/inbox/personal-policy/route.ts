import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertOwnerCaller, assertPersonCaller } from '@/lib/api/people-only';
import { assertInboxOn, auditInboxSetup, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { setOwnersReadPersonal } from '@/lib/communications/inbox-settings-service';
import { personalInboxPolicySchema } from '@/lib/communications/schemas';

export const dynamic = 'force-dynamic';

/**
 * Settings > Email, Personal inboxes: whether Owners (and whoever manages inboxes) may read people's
 * personal inboxes. A workspace switch about people's own mail: an Owner only, by role (403 owner_only),
 * through their own API key (no connected AI tool carries the scope), never an agent (403 people_only), on a key that carries
 * inbound_email.manage. Answers { owners_read_personal }.
 */
export const PUT = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  assertOwnerCaller(ctx.access, 'decides whether Owners read personal inboxes');
  assertInboxOn(ctx.access);
  const body = ctx.body as { owners_read_personal: boolean };
  const result = await inboxApi(() => setOwnersReadPersonal(inboxContextOf(ctx), body.owners_read_personal));
  auditInboxSetup(ctx, { method: 'PUT', endpoint: '/api/v1/inbox/personal-policy', entityType: 'business_settings', body, after: result, statusCode: 200 });
  return success(result);
}, { schema: personalInboxPolicySchema, permission: 'inbound_email.manage' });
