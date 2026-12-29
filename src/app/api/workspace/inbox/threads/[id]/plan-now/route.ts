import { inboxRoute } from '@/lib/communications/inbox-route';
import { planNow } from '@/lib/communications/inbox-service';

export const dynamic = 'force-dynamic';

/** Make a plan: the agent reads the newest email now, whether it never did or read it as nothing to do. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => planNow(ctx, id));
}
