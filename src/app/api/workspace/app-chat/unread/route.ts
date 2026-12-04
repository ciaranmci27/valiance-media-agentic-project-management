import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { appChatUnread } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/** Unread answers in the app, for the Ask button's dot: the same answer as GET /api/v1/chat/app/unread. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return appChatUnread(service, { id: memberId, access, channel: 'app' });
  }, { noStore: true });
}
