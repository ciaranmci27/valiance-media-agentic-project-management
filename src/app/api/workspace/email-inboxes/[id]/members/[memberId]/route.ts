import { inboxRoute } from '@/lib/communications/inbox-route';
import { removeInboxMemberById } from '@/lib/communications/inbox-members';

export const dynamic = 'force-dynamic';

/** Take a person or group out of a shared inbox. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string; memberId: string }> }) {
  const { id, memberId } = await params;
  return inboxRoute((ctx) => removeInboxMemberById(ctx, id, memberId));
}
