import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { undoSenderCheck, senderCheckSchema } from '@/lib/communications/sender-checks';

export const dynamic = 'force-dynamic';

/** Undo "This is really them" or "Report as fake": the emails it changed go back to the standing they had before. Answers { message_ids, standing, verdict: null }. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => {
    const body = await readBody(request, senderCheckSchema);
    return undoSenderCheck(ctx, id, body.message_id);
  });
}
