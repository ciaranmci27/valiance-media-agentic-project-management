import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { listAppChats } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/** The signed-in person's chats: the same answer as GET /api/v1/chat/app/conversations. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return listAppChats(service, { id: memberId, access, channel: 'app' });
  }, { noStore: true });
}
