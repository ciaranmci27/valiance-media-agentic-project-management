import { inboxRoute } from '@/lib/communications/inbox-route';
import { addMeToInbox } from '@/lib/communications/inbox-members';

export const dynamic = 'force-dynamic';

/** Add me: an Owner joins a shared inbox in one click. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => addMeToInbox(ctx, id));
}
