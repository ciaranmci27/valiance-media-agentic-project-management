import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { makeInboxPersonal } from '@/lib/communications/inbox-settings-service';
import { makeInboxPersonalSchema } from '@/lib/communications/schemas';

export const dynamic = 'force-dynamic';

/** An Owner makes a shared inbox someone's personal inbox, when nobody else reads it. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => makeInboxPersonal(ctx, id, (await readBody(request, makeInboxPersonalSchema)).person_id));
}
