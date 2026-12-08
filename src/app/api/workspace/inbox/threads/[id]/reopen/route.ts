import { inboxRoute } from '@/lib/communications/inbox-route';
import { reopenThread } from '@/lib/communications/inbox-service';

export const dynamic = 'force-dynamic';

/** Reopen a handled thread: its newest handled email waits on a person again. Reminders stay as they are. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => reopenThread(ctx, id));
}
