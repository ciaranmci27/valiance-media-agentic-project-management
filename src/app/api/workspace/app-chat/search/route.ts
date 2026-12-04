import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { searchAppChat } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/** Searches the signed-in person's chat messages: the same answer as GET /api/v1/chat/app/search. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    const params = new URL(request.url).searchParams;
    return searchAppChat(service, { id: memberId, access, channel: 'app' }, params.get('q') ?? '', { agentId: params.get('agent_id') });
  }, { noStore: true });
}
