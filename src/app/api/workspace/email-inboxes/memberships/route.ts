import { inboxRoute } from '@/lib/communications/inbox-route';
import { myInboxMemberships } from '@/lib/communications/inbox-members';

export const dynamic = 'force-dynamic';

/** The shared inboxes you are in, with who else is in each and who handles it. */
export async function GET() {
  return inboxRoute((ctx) => myInboxMemberships(ctx));
}
