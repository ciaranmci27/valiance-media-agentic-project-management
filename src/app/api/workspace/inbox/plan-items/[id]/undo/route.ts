import { inboxRoute } from '@/lib/communications/inbox-route';
import { undoPlanItemView } from '@/lib/communications/inbox-plans';

export const dynamic = 'force-dynamic';

/**
 * A person undoes one thing the agent did; a task changed since is left alone
 * and reported. Answers what undo reported with { item }. Takes an Idempotency-Key.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => undoPlanItemView(ctx, id), 200, { request });
}
