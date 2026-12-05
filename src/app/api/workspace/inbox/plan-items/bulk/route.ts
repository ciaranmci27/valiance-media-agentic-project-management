import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { bulkPlanItems, bulkPlanItemsSchema } from '@/lib/communications/inbox-plans';

export const dynamic = 'force-dynamic';

/**
 * Accepts or dismisses up to 100 of the agent's proposals at once:
 * { action: 'accept' | 'dismiss', ids, edits?: { [id]: accept's edits } }.
 * Each item goes through the single action with its own checks; answers 200
 * with { results: [{ id, ok: true, item, created? } | { id, ok: false, status, error }] }
 * even when some fail. Takes an Idempotency-Key.
 */
export async function POST(request: Request) {
  return inboxRoute(async (ctx) => bulkPlanItems(ctx, await readBody(request, bulkPlanItemsSchema)), 200, { request });
}
