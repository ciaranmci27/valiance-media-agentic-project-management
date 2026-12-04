import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { listAppChatRefs } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/** What the signed-in person may point a chat message at: the same answer as GET /api/v1/chat/app/refs. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    const params = new URL(request.url).searchParams;
    return listAppChatRefs(service, { id: memberId, access, channel: 'app' }, { q: params.get('q'), agentId: params.get('agent_id'), ids: params.get('ids') });
  }, { noStore: true });
}
