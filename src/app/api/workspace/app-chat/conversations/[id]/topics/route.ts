import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { listAppChatTopics, startAppChatTopic } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/** The topics of the signed-in person's conversation with one agent: the same as GET /api/v1/chat/app/conversations/{id}/topics. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return listAppChatTopics(service, { id: memberId, access, channel: 'app' }, id);
  }, { noStore: true });
}

/** Starts a new topic with the agent: the same as POST /api/v1/chat/app/conversations/{id}/topics. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return startAppChatTopic(service, { id: memberId, access, channel: 'app' }, id);
  }, { noStore: true });
}
