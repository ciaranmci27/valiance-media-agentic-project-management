import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { stopChatMessage } from '@/lib/chat/stream';

export const dynamic = 'force-dynamic';

/** Stops the answer to a request the signed-in person sent: the same as POST /api/v1/chat/messages/{id}/stop. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return stopChatMessage(service, { id: memberId, access }, id);
  }, { noStore: true });
}
