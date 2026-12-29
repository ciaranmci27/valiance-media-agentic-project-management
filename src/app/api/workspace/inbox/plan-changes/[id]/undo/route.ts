import { inboxRoute } from '@/lib/communications/inbox-route';
import { undoPlanChange } from '@/lib/communications/plan-changes';

export const dynamic = 'force-dynamic';

/** Takes back what the agent changed on a plan because of a chat message. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => undoPlanChange(ctx, id));
}
