import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { setSenderCheck, senderCheckSchema } from '@/lib/communications/sender-checks';

export const dynamic = 'force-dynamic';

/** "Report as fake": the email (the newest when message_id is left out) becomes suspicious, so the agent's plans for it only propose and nothing applies on its own. Answers { message_ids, standing, verdict }; POST .../sender-check/undo takes it back. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => {
    const body = await readBody(request, senderCheckSchema);
    return setSenderCheck(ctx, id, body.message_id, 'fake');
  });
}
