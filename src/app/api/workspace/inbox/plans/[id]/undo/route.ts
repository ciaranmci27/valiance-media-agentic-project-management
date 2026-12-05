import { inboxRoute } from '@/lib/communications/inbox-route';
import { undoWholePlanView } from '@/lib/communications/inbox-plans';

export const dynamic = 'force-dynamic';

/**
 * A person undoes everything the agent did with one message. Answers
 * { items, plan_items }: what each undo reported, and the plan's items as the
 * thread shows them now. Takes an Idempotency-Key.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => undoWholePlanView(ctx, id), 200, { request });
}
