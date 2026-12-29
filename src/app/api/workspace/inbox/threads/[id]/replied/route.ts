import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { markReplied, repliedUndoSchema, undoReplied } from '@/lib/communications/inbox-replied';

export const dynamic = 'force-dynamic';

/** The person answered from their own mail. Nothing is sent. Finishes the conversation when nothing else waits, and answers the receipt its Undo sends back. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => markReplied(ctx, id));
}

/** Undo "I replied" with its receipt. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => undoReplied(ctx, id, await readBody(request, repliedUndoSchema)));
}
