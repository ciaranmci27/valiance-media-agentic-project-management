import { emailSetupRequest, setupRequestSchema } from '@/lib/communications/email-setup-request';
import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { InboxError } from '@/lib/communications/inbox-service';

// A request to connect a private mailbox must come from that person in PM.
// Agents cannot initiate their own access to a teammate's email.
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return inboxRoute(ctx => {
    const parsed = setupRequestSchema.safeParse({ source: new URL(request.url).searchParams.get('source') });
    if (!parsed.success) throw new InboxError(422, 'Choose an inbox setup page.');
    return emailSetupRequest(ctx, parsed.data.source);
  });
}

export async function POST(request: Request) {
  return inboxRoute(async ctx => emailSetupRequest(ctx, (await readBody(request, setupRequestSchema)).source, true));
}
