import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { sendAppMessage } from '@/lib/chat/app';
import { appChatSendSchema } from '@/lib/chat/app-chat';

export const dynamic = 'force-dynamic';

/** The signed-in person writes to an agent: the same as POST /api/v1/chat/app/messages (one code path). */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return sendAppMessage(service, { id: memberId, access, channel: 'app' }, await readWorkspaceBody(request, appChatSendSchema));
  }, { status: 201, noStore: true });
}
