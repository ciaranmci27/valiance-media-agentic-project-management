import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { listInboxMembers, setInboxMember } from '@/lib/communications/inbox-members';
import { inboxMemberSchema } from '@/lib/communications/schemas';

export const dynamic = 'force-dynamic';

/** A shared inbox's members (people and groups) and each one's role. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute((ctx) => listInboxMembers(ctx, id));
}

/** Add a person or group, or change their role (member or handler). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => setInboxMember(ctx, id, await readBody(request, inboxMemberSchema)));
}
