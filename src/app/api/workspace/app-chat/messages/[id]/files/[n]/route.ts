import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { fetchPersonChatFile } from '@/lib/chat/app-files';

export const dynamic = 'force-dynamic';

/** One file of the signed-in person's own chat message, streamed: the same as GET /api/v1/chat/app/messages/{id}/files/{n}. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  const { id, n } = await params;
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return fetchPersonChatFile(service, { id: memberId, access, channel: 'app' }, id, n);
  }, { noStore: true });
}
