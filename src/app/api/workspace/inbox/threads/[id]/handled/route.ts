import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { handledUndoSchema, markThreadHandled, undoThreadHandled } from '@/lib/communications/inbox-service';

export const dynamic = 'force-dynamic';

/** A person dealt with the thread. Nothing is sent. Answers what changed and the receipt its Undo sends back. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => markThreadHandled(ctx, id));
}

/** Undo Done with its receipt: the emails, suggestions and replies owed go back as they were, and the reminders it closed open again. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => undoThreadHandled(ctx, id, await readBody(request, handledUndoSchema)));
}
