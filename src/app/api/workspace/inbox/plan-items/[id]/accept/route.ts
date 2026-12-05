import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { acceptPlanItemSchema, acceptPlanItemView } from '@/lib/communications/inbox-plans';

export const dynamic = 'force-dynamic';

/**
 * A person accepts the agent's proposal, optionally changing its project,
 * task, title or date: applied as theirs. Answers { item, created? }: the
 * item as the thread shows it and what it made. Takes an Idempotency-Key.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => {
    const text = await request.text();
    const edits = text.trim() ? await readBody(new Request(request.url, { method: 'POST', body: text }), acceptPlanItemSchema) : {};
    return acceptPlanItemView(ctx, id, edits);
  }, 200, { request });
}
