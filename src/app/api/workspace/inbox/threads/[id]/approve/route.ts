import { approvePlan, undoApprove, undoApproveSchema } from '@/lib/communications/inbox-approve';
import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { approvePlanSchema } from '@/lib/communications/plan-schemas';

export const dynamic = 'force-dynamic';

/** Approve what is ticked and set the rest aside; the conversation is done when nothing else waits. Answers the receipt its Undo sends back. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => approvePlan(ctx, id, await readBody(request, approvePlanSchema)), 200, { request });
}

/** Undo an approval with its receipt. Somebody already on one of its tasks: `started` names them and nothing changes until it is asked again. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => undoApprove(ctx, id, await readBody(request, undoApproveSchema)));
}
