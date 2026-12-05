import { inboxRoute } from '@/lib/communications/inbox-route';
import { dismissPlanItemView } from '@/lib/communications/inbox-plans';

export const dynamic = 'force-dynamic';

/** A person turns down the agent's proposal. Answers { dismissed, item }. Takes an Idempotency-Key. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => dismissPlanItemView(ctx, id), 200, { request });
}
