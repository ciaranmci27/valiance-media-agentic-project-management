import { inboxRoute } from '@/lib/communications/inbox-route';
import { restorePlanItemView } from '@/lib/communications/inbox-plans';

export const dynamic = 'force-dynamic';

/**
 * A person takes back an undo (the item's work comes back) or a skip (the
 * suggestion waits again). Answers { restored, state, item }. Takes an Idempotency-Key.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => restorePlanItemView(ctx, id), 200, { request });
}
