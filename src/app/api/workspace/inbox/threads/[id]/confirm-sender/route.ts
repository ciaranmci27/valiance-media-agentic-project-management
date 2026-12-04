import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { setSenderCheck, senderCheckSchema } from '@/lib/communications/sender-checks';

export const dynamic = 'force-dynamic';

/** "This is really them": the email (the newest when message_id is left out) and the address's other unconfirmed emails in the conversation become known, and later email from the address reads as known. Answers { message_ids, standing, verdict }; POST .../sender-check/undo takes it back. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => {
    const body = await readBody(request, senderCheckSchema);
    return setSenderCheck(ctx, id, body.message_id, 'real');
  });
}
