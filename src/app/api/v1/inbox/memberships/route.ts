import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { myInboxMemberships } from '@/lib/communications/inbox-members';

export const dynamic = 'force-dynamic';

/**
 * The shared inboxes the key's member is in (as a person, through a group, or
 * as a handler), each with its members and who handles it, and the member's
 * own role. Read only.
 */
export const GET = withApi(async (ctx) => success(await inboxApi(() => myInboxMemberships(inboxContextOf(ctx)))),
  { permission: ['inbound_email.read', 'inbound_email.manage', 'inbound_email.personal'] });
